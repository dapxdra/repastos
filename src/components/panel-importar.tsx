"use client";
import { useId, useMemo, useState } from "react";
import { AlertTriangle, FileUp, GitMerge, Split, X } from "lucide-react";
import { TIPOS_ZONA, TIPOS_ZONA_IDS, detectarTipoZona, formatArea, formatNum, plural, type TipoZona, type UnidadArea } from "@/lib/dominio";
import { MAX_HA_IMPORTADO, type Poligono, type PoligonoImportado } from "@/lib/importar-mapa";
import { ANCHO_DEFECTO, ANCHO_MAX_M, ANCHO_MIN_M, franja } from "@/lib/franja";
import turfArea from "@turf/area";
import intersect from "@turf/intersect";
import { featureCollection, polygon } from "@turf/helpers";
import { SelectorPasto, type OpcionPasto } from "@/components/selector-pasto";
import type { Resultado } from "@/lib/acciones";

/**
 * Cada polígono del archivo se vuelve un potrero nuevo, actualiza uno existente (conserva su historial),
 * sale de dividir uno existente (hereda su historial) o queda como área no pastoreable.
 */
export type FilaImport = {
  nombre: string;
  incluir: boolean;
  potreroId: string | null;
  zona: TipoZona | null;
  /** Solo si una línea se importa como franja: ancho en metros tal como lo escribe el usuario */
  ancho: string | null;
  /** Pieza de un potrero dividido: hereda su módulo, pasto, objetivos e historial */
  copiaDe: string | null;
  /** Potreros existentes que quedaron dentro de este (se unen al que se actualiza, con su historial) */
  absorbe: string[];
};

export type ExistenteImport = { id: string; nombre: string; geometria: Poligono | null; areaHa: number | null };
export type ZonaExistente = { id: string; nombre: string; tipo: TipoZona; geometria: Poligono };
type AccionQuitar = "conservar" | "sin_limite" | "eliminar";

export const anchoNum = (a: string | null) => (a == null ? null : Number(a.replace(",", ".")));
const anchoValido = (n: number | null) => n != null && Number.isFinite(n) && n >= ANCHO_MIN_M && n <= ANCHO_MAX_M;

const cacheFranjas = new WeakMap<PoligonoImportado, Map<number, { geometria: Poligono; areaHa: number }>>();

/** Geometría y área que tendrá la fila: el polígono del archivo o la franja de la línea con su ancho. */
export function formaFila(p: PoligonoImportado, f: FilaImport | undefined): { geometria: Poligono; areaHa: number } {
  const n = anchoNum(f?.ancho ?? null);
  if (!p.eje || !anchoValido(n)) return p;
  let m = cacheFranjas.get(p);
  if (!m) cacheFranjas.set(p, (m = new Map()));
  let r = m.get(n!);
  if (!r) {
    const g = franja(p.eje, n!) ?? p.geometria;
    r = { geometria: g, areaHa: turfArea({ type: "Feature", geometry: g, properties: {} }) / 10_000 };
    m.set(n!, r);
  }
  return r;
}

/** Normaliza nombres para emparejar "Potrero 7" con "potrero  7" o "POTRERO 7". */
export const normalizar = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

// ───────────── Traslapes ─────────────

const caja = (g: Poligono) => {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of g.coordinates[0]) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
};
const tocan = (a: number[], b: number[]) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const m2 = (g: Poligono) => turfArea({ type: "Feature", geometry: g, properties: {} });

/** m² en común entre dos polígonos (0 si no se tocan o si alguno es inválido). */
function enComun(a: Poligono, b: Poligono): number {
  try {
    const i = intersect(featureCollection([polygon(a.coordinates), polygon(b.coordinates)]));
    return i ? turfArea(i) : 0;
  } catch {
    return 0;
  }
}

/** Relación entre un polígono del archivo (i) y un potrero existente (j). */
type Traslape = { i: number; j: string; comun: number; cubreI: number; cubreJ: number };

/** Qué parte de cada polígono del archivo cae sobre cada potrero existente (solo pares que se tocan de verdad). */
export function traslapes(poligonos: PoligonoImportado[], existentes: ExistenteImport[]): Traslape[] {
  const conGeo = existentes.filter((e): e is ExistenteImport & { geometria: Poligono } => !!e.geometria).map((e) => ({ ...e, caja: caja(e.geometria), m2: m2(e.geometria) }));
  const out: Traslape[] = [];
  poligonos.forEach((p, i) => {
    if (p.soloFranja) return;
    const cp = caja(p.geometria);
    const mp = p.areaHa * 10_000;
    for (const e of conGeo) {
      if (!tocan(cp, e.caja)) continue;
      const comun = enComun(p.geometria, e.geometria);
      // Menos de 2 % de cualquiera de los dos: es solo el borde compartido con un vecino
      if (comun < 1 || (comun / mp < 0.02 && comun / e.m2 < 0.02)) continue;
      out.push({ i, j: e.id, comun, cubreI: comun / mp, cubreJ: comun / e.m2 });
    }
  });
  return out;
}

/**
 * Propuesta inicial para cada polígono del archivo, encima del mapa actual:
 * 1. Mismo nombre que un potrero existente → actualiza su límite.
 * 2. Se traslapa con un potrero (cada uno cubre ≥ 50 % del otro, o es el que más se le parece) → actualiza ese potrero.
 * 3. Varios polígonos dentro de un mismo potrero → se dividió: el más grande conserva el potrero y los demás heredan su historial.
 * 4. Un polígono que cubre varios potreros → se unieron: el más grande se actualiza y absorbe a los demás.
 * 5. Nombres como «Bosque» o «Camino» → área no pastoreable. Lo demás, potrero nuevo.
 */
export function filasIniciales(poligonos: PoligonoImportado[], existentes: ExistenteImport[], rel: Traslape[] = traslapes(poligonos, existentes)): FilaImport[] {
  const porNombre = new Map(existentes.map((p) => [normalizar(p.nombre), p.id]));
  // «Bosque», «Camino», «Quebrada»… son áreas no pastoreables aunque caigan sobre un potrero: no lo reemplazan
  const esZona = (i: number) => !porNombre.has(normalizar(poligonos[i].nombre)) && detectarTipoZona(poligonos[i].nombre) != null;
  const fuertes = rel.filter((r) => (r.cubreI >= 0.5 || r.cubreJ >= 0.5) && !esZona(r.i));
  // Heredero de cada potrero existente: el polígono con su mismo nombre o, si no, el que más área comparte con él
  const heredero = new Map<string, number>();
  poligonos.forEach((p, i) => {
    const id = porNombre.get(normalizar(p.nombre));
    if (id && !p.soloFranja && !heredero.has(id)) heredero.set(id, i);
  });
  for (const r of [...fuertes].sort((a, b) => b.comun - a.comun)) if (!heredero.has(r.j)) heredero.set(r.j, r.i);
  const conNombre = new Set([...heredero.entries()].filter(([id, i]) => porNombre.get(normalizar(poligonos[i].nombre)) === id).map(([, i]) => i));

  const filas: FilaImport[] = poligonos.map((p, i) => {
    if (p.soloFranja) {
      // Línea abierta: camino, quebrada, cerca… siempre como franja no pastoreable
      const zona = detectarTipoZona(p.nombre) ?? "camino";
      return { nombre: p.nombre, incluir: true, potreroId: null, zona, ancho: String(ANCHO_DEFECTO[zona]), copiaDe: null, absorbe: [] };
    }
    const base = { nombre: p.nombre, incluir: p.areaHa <= MAX_HA_IMPORTADO, ancho: null, absorbe: [] as string[] };
    const propio = [...heredero.entries()].find(([, k]) => k === i && conNombre.has(i))?.[0] ?? [...heredero.entries()].find(([, k]) => k === i)?.[0];
    if (propio) return { ...base, potreroId: propio, zona: null, copiaDe: null };
    // ¿Pieza de un potrero que se dividió? (este polígono cae casi entero dentro de un potrero que ya tiene heredero)
    const madre = fuertes.filter((r) => r.i === i && r.cubreI >= 0.6).sort((a, b) => b.comun - a.comun)[0];
    if (madre) return { ...base, potreroId: null, zona: null, copiaDe: madre.j };
    const zona = detectarTipoZona(p.nombre);
    return { ...base, potreroId: null, zona, copiaDe: null };
  });

  // Uniones: potreros que quedaron casi enteros dentro de un polígono que ya actualiza a otro
  const usados = new Set(filas.flatMap((f) => (f.potreroId ? [f.potreroId] : [])));
  const madres = new Set(filas.flatMap((f) => (f.copiaDe ? [f.copiaDe] : [])));
  for (const r of [...fuertes].sort((a, b) => b.comun - a.comun)) {
    const f = filas[r.i];
    if (!f.potreroId || f.potreroId === r.j || usados.has(r.j) || madres.has(r.j) || r.cubreJ < 0.6) continue;
    if (heredero.get(r.j) !== r.i) continue;
    f.absorbe.push(r.j);
    usados.add(r.j);
  }
  return filas;
}

type Props = {
  archivo: string;
  poligonos: PoligonoImportado[];
  avisos: string[];
  filas: FilaImport[];
  setFilas: (f: FilaImport[]) => void;
  fincas: { id: string; nombre: string }[];
  modulos: { id: string; nombre: string }[];
  existentes: ExistenteImport[];
  zonasExistentes: ZonaExistente[];
  unidad: UnidadArea;
  tiposPasto: OpcionPasto[];
  guardarTipoPasto?: (payload: string) => Promise<Resultado>;
  enfocar: (i: number) => void;
  importar: (payload: string) => Promise<Resultado>;
  onCancelar: () => void;
  onListo: (mensaje: string) => void;
};

export function PanelImportar({
  archivo,
  poligonos,
  avisos,
  filas,
  setFilas,
  fincas,
  modulos,
  existentes,
  zonasExistentes,
  unidad,
  tiposPasto,
  guardarTipoPasto,
  enfocar,
  importar,
  onCancelar,
  onListo,
}: Props) {
  const uid = useId();
  const [fincaId, setFincaId] = useState(fincas[0]?.id ?? "");
  const [tipoPasto, setTipoPasto] = useState("");
  const [moduloId, setModuloId] = useState("");
  const [diasDescanso, setDiasDescanso] = useState("30");
  const [diasOcupacion, setDiasOcupacion] = useState("1");
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [quitar, setQuitar] = useState<Record<string, AccionQuitar>>({});
  /** Zonas viejas que NO se reemplazan aunque el archivo traiga una parecida */
  const [conservarZonas, setConservarZonas] = useState<Set<string>>(new Set());

  const nombreDe = useMemo(() => new Map(existentes.map((e) => [e.id, e.nombre])), [existentes]);
  const rel = useMemo(() => traslapes(poligonos, existentes), [poligonos, existentes]);
  const vecinos = useMemo(() => {
    const m = new Map<number, string[]>();
    for (const r of [...rel].sort((a, b) => b.comun - a.comun)) m.set(r.i, [...(m.get(r.i) ?? []), r.j]);
    return m;
  }, [rel]);

  const elegidas = filas.map((f, i) => ({ ...f, i })).filter((f) => f.incluir);
  const nuevos = elegidas.filter((f) => !f.potreroId && !f.zona).length;
  const divididos = elegidas.filter((f) => !f.potreroId && !f.zona && f.copiaDe).length;
  const zonas = elegidas.filter((f) => f.zona).length;
  const actualizados = elegidas.length - nuevos - zonas;
  const unidos = elegidas.reduce((s, f) => s + (f.potreroId ? f.absorbe.length : 0), 0);
  const areaElegida = elegidas.reduce((s, f) => s + formaFila(poligonos[f.i], f).areaHa, 0);
  const cambiar = (i: number, c: Partial<FilaImport>) => setFilas(filas.map((f, j) => (j === i ? { ...f, ...c } : f)));
  const destinosUsados = new Set(elegidas.flatMap((f) => (f.potreroId ? [f.potreroId] : [])));
  const absorbidos = new Set(elegidas.flatMap((f) => (f.potreroId ? f.absorbe : [])));
  const madres = new Set(elegidas.flatMap((f) => (!f.potreroId && !f.zona && f.copiaDe ? [f.copiaDe] : [])));

  // Potreros dibujados que el archivo no toca en ninguna fila
  const fuera = existentes.filter((e) => e.geometria && !destinosUsados.has(e.id) && !absorbidos.has(e.id) && !madres.has(e.id));
  // Áreas no pastoreables viejas que el archivo vuelve a traer (se reemplazan para no descontarlas dos veces)
  const zonasRepetidas = useMemo(() => {
    const nuevasZonas = elegidas.filter((f) => f.zona).map((f) => formaFila(poligonos[f.i], f).geometria);
    if (!nuevasZonas.length) return [];
    return zonasExistentes.filter((z) => {
      const cz = caja(z.geometria);
      const mz = m2(z.geometria);
      return nuevasZonas.some((g) => {
        if (!tocan(cz, caja(g))) return false;
        const c = enComun(z.geometria, g);
        return c / mz >= 0.5 || c / m2(g) >= 0.5;
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filas, poligonos, zonasExistentes]);

  async function enviar() {
    setError(null);
    if (!elegidas.length) return setError("Selecciona al menos un polígono.");
    const vacio = elegidas.find((f) => !f.nombre.trim());
    if (vacio) return setError(`Fila ${vacio.i + 1}: escribe un nombre.`);
    const malAncho = elegidas.find((f) => f.ancho != null && !anchoValido(anchoNum(f.ancho)));
    if (malAncho) return setError(`Fila ${malAncho.i + 1}: el ancho debe estar entre ${ANCHO_MIN_M} y ${ANCHO_MAX_M} m.`);
    const choque = elegidas.find((f) => f.potreroId && f.absorbe.some((a) => destinosUsados.has(a) || madres.has(a)));
    if (choque) return setError(`Fila ${choque.i + 1}: un potrero que se une no puede actualizarse ni dividirse en otra fila.`);
    const aQuitar = Object.entries(quitar).filter(([id, a]) => a !== "conservar" && fuera.some((e) => e.id === id));
    const eliminar = aQuitar.filter(([, a]) => a === "eliminar").length;
    if (eliminar && !confirm(`Se eliminarán ${plural(eliminar, "potrero")} con todo su historial. ¿Continuar?`)) return;
    setEnviando(true);
    const r = await importar(
      JSON.stringify({
        fincaId,
        tipoPasto,
        moduloId,
        diasDescanso,
        diasOcupacion,
        items: elegidas.map((f) =>
          f.ancho != null && poligonos[f.i].eje
            ? { nombre: f.nombre.trim(), potreroId: null, zona: f.zona, eje: poligonos[f.i].eje, anchoM: anchoNum(f.ancho) }
            : {
                nombre: f.nombre.trim(),
                potreroId: f.zona ? null : f.potreroId,
                zona: f.zona,
                geometria: JSON.stringify(poligonos[f.i].geometria),
                absorbe: f.zona || !f.potreroId ? [] : f.absorbe,
                copiaDe: f.zona || f.potreroId ? null : f.copiaDe,
              },
        ),
        quitar: aQuitar.map(([potreroId, accion]) => ({ potreroId, accion })),
        zonasReemplazadas: zonasRepetidas.filter((z) => !conservarZonas.has(z.id)).map((z) => z.id),
      }),
    );
    setEnviando(false);
    if (r?.ok) onListo(r.mensaje ?? "Importación lista");
    else setError(r?.error ?? "No se pudo importar.");
  }

  return (
    <div className="card overflow-hidden" aria-labelledby={`${uid}-t`}>
      <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h2 id={`${uid}-t`} className="flex items-center gap-2 font-bold">
            <FileUp className="size-4 text-primary" aria-hidden /> Importar mapa
          </h2>
          <p className="truncate text-xs text-muted" title={archivo}>{archivo} · {poligonos.length} polígono{poligonos.length === 1 ? "" : "s"}</p>
        </div>
        <button type="button" className="btn-ghost -mr-2" onClick={onCancelar} aria-label="Cancelar importación" title="Cancelar sin importar nada">
          <X className="size-4" aria-hidden />
        </button>
      </div>

      <div className="space-y-3 px-4 py-3">
        {existentes.some((e) => e.geometria) && (
          <p className="rounded-lg bg-sky-soft px-3 py-2 text-xs text-sky">
            El archivo se acomoda sobre tu mapa: cada polígono se emparejó por nombre y por forma con tus potreros. Los que se actualizan conservan su historial;
            las divisiones heredan el historial del potrero original y las uniones juntan el de todos. Revisa cada fila antes de importar.
          </p>
        )}
        {avisos.map((a) => (
          <p key={a} className="flex gap-2 rounded-lg bg-accent-soft px-3 py-2 text-xs text-accent">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {a}
          </p>
        ))}
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <label className="label" htmlFor={`${uid}-finca`}>Finca para los nuevos</label>
            <select id={`${uid}-finca`} className="input" value={fincaId} onChange={(e) => setFincaId(e.target.value)}>
              {fincas.map((f) => <option key={f.id} value={f.id}>{f.nombre}</option>)}
            </select>
          </div>
          {modulos.length > 0 && (
            <div className="col-span-2">
              <label className="label" htmlFor={`${uid}-modulo`} data-tip="Se aplica a los nuevos y a los actualizados. «No cambiar» respeta el módulo que ya tienen o heredan">Módulo</label>
              <select id={`${uid}-modulo`} className="input" value={moduloId} onChange={(e) => setModuloId(e.target.value)}>
                <option value="">No cambiar / sin módulo</option>
                {modulos.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}
              </select>
            </div>
          )}
          <div className="col-span-2">
            <label className="label" htmlFor={`${uid}-pasto`} data-tip="Se aplica a los nuevos y a los actualizados. Vacío = no cambiar">Tipo de pasto</label>
            <SelectorPasto id={`${uid}-pasto`} opciones={tiposPasto} guardar={guardarTipoPasto} value={tipoPasto} onChange={setTipoPasto} vacio="No cambiar" />
          </div>
          <div>
            <label className="label" htmlFor={`${uid}-desc`}>Días descanso</label>
            <input id={`${uid}-desc`} className="input" type="number" inputMode="numeric" min={1} value={diasDescanso} onChange={(e) => setDiasDescanso(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor={`${uid}-ocup`}>Días ocupación</label>
            <input id={`${uid}-ocup`} className="input" type="number" inputMode="numeric" min={1} value={diasOcupacion} onChange={(e) => setDiasOcupacion(e.target.value)} />
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between border-y border-border bg-surface-2 px-4 py-2 text-xs">
        <span className="font-semibold">{elegidas.length} de {filas.length} · <span className="num">{formatArea(areaElegida, unidad, 1)}</span></span>
        <span className="flex gap-1">
          <button type="button" className="rounded px-2 py-1 font-medium text-primary hover:bg-surface" onClick={() => setFilas(filas.map((f, i) => ({ ...f, incluir: poligonos[i].areaHa <= MAX_HA_IMPORTADO })))} title="Incluir todos los polígonos">Todos</button>
          <button type="button" className="rounded px-2 py-1 font-medium text-primary hover:bg-surface" onClick={() => setFilas(filas.map((f) => ({ ...f, incluir: false })))} title="No incluir ninguno">Ninguno</button>
        </span>
      </div>

      <ol className="max-h-[46dvh] divide-y divide-border overflow-y-auto" aria-label="Polígonos del archivo">
        {filas.map((f, i) => {
          const p = poligonos[i];
          const forma = formaFila(p, f);
          const grande = forma.areaHa > MAX_HA_IMPORTADO;
          const valor = f.ancho != null ? `franja:${f.zona}` : f.zona ? `zona:${f.zona}` : f.potreroId ? f.potreroId : f.copiaDe ? `copia:${f.copiaDe}` : "";
          const cerca = vecinos.get(i) ?? [];
          return (
            <li key={i} className={`px-4 py-2.5 ${f.incluir ? "" : "opacity-60"}`} data-testid="fila-import">
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-5 shrink-0 accent-[var(--primary)]"
                  checked={f.incluir}
                  disabled={grande}
                  onChange={(e) => cambiar(i, { incluir: e.target.checked })}
                  aria-label={`Incluir polígono ${i + 1}`}
                />
                <button type="button" onClick={() => enfocar(i)} className="grid size-6 shrink-0 place-items-center rounded-full bg-accent text-[11px] font-bold text-white" aria-label={`Ver polígono ${i + 1} en el mapa`}>
                  {i + 1}
                </button>
                <input
                  className="input min-h-9 flex-1 py-1 text-sm"
                  value={f.nombre}
                  onChange={(e) => cambiar(i, { nombre: e.target.value })}
                  aria-label={`Nombre del polígono ${i + 1}`}
                  maxLength={120}
                />
              </div>
              <div className="mt-1.5 flex items-center gap-2 pl-[3.25rem] text-xs">
                <span className={`num shrink-0 ${grande ? "font-semibold text-danger" : "text-muted"}`}>
                  {formatArea(forma.areaHa, unidad)}
                  {grande && " · demasiado grande"}
                </span>
                <select
                  className="input min-h-8 flex-1 py-0 text-xs"
                  value={valor}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val.startsWith("franja:")) {
                      const t = val.slice(7) as TipoZona;
                      // Al cambiar de tipo se propone su ancho típico, salvo que el usuario ya lo haya ajustado
                      const ancho = f.ancho == null || (f.zona && f.ancho === String(ANCHO_DEFECTO[f.zona])) ? String(ANCHO_DEFECTO[t]) : f.ancho;
                      cambiar(i, { zona: t, potreroId: null, ancho, copiaDe: null, absorbe: [] });
                    } else if (val.startsWith("zona:")) cambiar(i, { zona: val.slice(5) as TipoZona, potreroId: null, ancho: null, copiaDe: null, absorbe: [] });
                    else if (val.startsWith("copia:")) cambiar(i, { zona: null, potreroId: null, ancho: null, copiaDe: val.slice(6), absorbe: [] });
                    else cambiar(i, { zona: null, potreroId: val || null, ancho: null, copiaDe: null, absorbe: val ? f.absorbe.filter((a) => a !== val) : [] });
                  }}
                  aria-label={`Destino del polígono ${i + 1}`}
                >
                  {p.eje && (
                    <optgroup label="Línea con ancho (no pastoreable)">
                      {TIPOS_ZONA_IDS.map((t) => (
                        <option key={t} value={`franja:${t}`}>Franja: {TIPOS_ZONA[t].label.split(" (")[0]}</option>
                      ))}
                    </optgroup>
                  )}
                  {!p.soloFranja && <option value="">Nuevo potrero</option>}
                  {!p.soloFranja && existentes.length > 0 && (
                    <optgroup label="Actualizar límite de (conserva el historial)">
                      {[...cerca.map((id) => existentes.find((x) => x.id === id)!), ...existentes.filter((x) => !cerca.includes(x.id))].map((x) => (
                        <option key={x.id} value={x.id} disabled={x.id !== f.potreroId && (destinosUsados.has(x.id) || absorbidos.has(x.id))}>
                          Actualizar: {x.nombre}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {!p.soloFranja && cerca.length > 0 && (
                    <optgroup label="Nuevo, dividido de (hereda el historial)">
                      {cerca.map((id) => (
                        <option key={id} value={`copia:${id}`} disabled={absorbidos.has(id)}>
                          Dividido de: {nombreDe.get(id)}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {!p.soloFranja && (
                    <optgroup label="Área no pastoreable">
                      {TIPOS_ZONA_IDS.map((t) => (
                        <option key={t} value={`zona:${t}`}>No pastoreable: {TIPOS_ZONA[t].label.split(" (")[0]}</option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
              {f.potreroId && !f.zona && cerca.some((id) => id !== f.potreroId) && (
                <div className="mt-1.5 pl-[3.25rem] text-xs">
                  <span className="flex items-center gap-1 text-muted" data-tip="Marca los potreros que quedaron dentro de este polígono: se borran y su historial pasa a este">
                    <GitMerge className="size-3.5" aria-hidden /> Unir con:
                  </span>
                  <span className="mt-1 flex flex-wrap gap-1.5">
                    {cerca
                      .filter((id) => id !== f.potreroId && !destinosUsados.has(id) && (!madres.has(id) || f.absorbe.includes(id)))
                      .map((id) => {
                        const on = f.absorbe.includes(id);
                        const t = rel.find((r) => r.i === i && r.j === id);
                        return (
                          <label key={id} className={`chip min-h-7 cursor-pointer px-2.5 ${on ? "bg-primary-soft text-primary-strong" : "bg-surface-2 text-muted"}`} title={t ? `Queda ${formatNum(t.cubreJ * 100, 0)} % dentro de este polígono` : undefined}>
                            <input
                              type="checkbox"
                              className="size-3.5 accent-[var(--primary)]"
                              checked={on}
                              onChange={(e) => cambiar(i, { absorbe: e.target.checked ? [...f.absorbe, id] : f.absorbe.filter((a) => a !== id) })}
                            />
                            {nombreDe.get(id)}
                          </label>
                        );
                      })}
                  </span>
                </div>
              )}
              {!f.potreroId && !f.zona && f.copiaDe && (
                <p className="mt-1.5 flex items-center gap-1 pl-[3.25rem] text-xs text-muted">
                  <Split className="size-3.5" aria-hidden /> Hereda pasto, módulo, objetivos, pastoreos, aforos y tiempos de espera de {nombreDe.get(f.copiaDe)}
                </p>
              )}
              {f.ancho != null && p.longitudM != null && (
                <div className="mt-1.5 flex items-center gap-2 pl-[3.25rem] text-xs text-muted">
                  <label htmlFor={`${uid}-ancho-${i}`}>Ancho</label>
                  <input
                    id={`${uid}-ancho-${i}`}
                    className={`input num min-h-8 w-20 py-0 text-xs ${anchoValido(anchoNum(f.ancho)) ? "" : "border-danger"}`}
                    type="number"
                    inputMode="decimal"
                    min={ANCHO_MIN_M}
                    max={ANCHO_MAX_M}
                    step="0.5"
                    value={f.ancho}
                    onChange={(e) => cambiar(i, { ancho: e.target.value })}
                    aria-label={`Ancho de la franja ${i + 1} (m)`}
                  />
                  <span>m · línea de <span className="num">{formatNum(p.longitudM, 0)}</span> m</span>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {(fuera.length > 0 || zonasRepetidas.length > 0) && (
        <details className="border-t border-border px-4 py-3 text-sm" open={fuera.length > 0 && fuera.length <= 8}>
          <summary className="cursor-pointer font-semibold">
            {fuera.length > 0 && `${plural(fuera.length, "potrero")} del mapa no ${fuera.length === 1 ? "está" : "están"} en el archivo`}
            {fuera.length > 0 && zonasRepetidas.length > 0 && " · "}
            {zonasRepetidas.length > 0 && `${plural(zonasRepetidas.length, "área no pastoreable", "áreas no pastoreables")} se reemplaza${zonasRepetidas.length === 1 ? "" : "n"}`}
          </summary>
          {fuera.length > 0 && (
            <>
              <p className="mt-2 text-xs text-muted">Si el archivo es solo una parte de la finca, consérvalos. Quitar el límite guarda su historial; eliminar lo borra.</p>
              <div className="mt-2 flex gap-1 text-xs">
                {(["conservar", "sin_limite", "eliminar"] as const).map((a) => (
                  <button key={a} type="button" className="rounded px-2 py-1 font-medium text-primary hover:bg-surface-2" onClick={() => setQuitar(Object.fromEntries(fuera.map((e) => [e.id, a])))}>
                    Todos: {a === "conservar" ? "conservar" : a === "sin_limite" ? "sin límite" : "eliminar"}
                  </button>
                ))}
              </div>
              <ul className="mt-1 max-h-48 divide-y divide-border overflow-y-auto">
                {fuera.map((e) => (
                  <li key={e.id} className="flex items-center gap-2 py-1.5">
                    <span className="min-w-0 flex-1 truncate">{e.nombre}</span>
                    <select
                      className={`input min-h-8 w-36 py-0 text-xs ${quitar[e.id] === "eliminar" ? "border-danger text-danger" : ""}`}
                      value={quitar[e.id] ?? "conservar"}
                      onChange={(ev) => setQuitar({ ...quitar, [e.id]: ev.target.value as AccionQuitar })}
                      aria-label={`Qué hacer con ${e.nombre}`}
                    >
                      <option value="conservar">Conservar</option>
                      <option value="sin_limite">Quitar del mapa</option>
                      <option value="eliminar">Eliminar</option>
                    </select>
                  </li>
                ))}
              </ul>
            </>
          )}
          {zonasRepetidas.length > 0 && (
            <>
              <p className="mt-3 text-xs text-muted">El archivo trae de nuevo estas áreas no pastoreables: se reemplazan para no descontarlas dos veces.</p>
              <ul className="mt-1 space-y-1">
                {zonasRepetidas.map((z) => (
                  <li key={z.id}>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="size-4 accent-[var(--primary)]"
                        checked={!conservarZonas.has(z.id)}
                        onChange={(e) => {
                          const s = new Set(conservarZonas);
                          if (e.target.checked) s.delete(z.id);
                          else s.add(z.id);
                          setConservarZonas(s);
                        }}
                      />
                      <span className="size-2.5 rounded-sm" style={{ background: TIPOS_ZONA[z.tipo].color }} aria-hidden />
                      Reemplazar «{z.nombre}»
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}

      <div className="space-y-2 border-t border-border px-4 py-3">
        {error && <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}
        <button type="button" className="btn w-full" onClick={enviar} disabled={enviando || !elegidas.length || !fincaId}>
          {enviando
            ? "Importando…"
            : nuevos === elegidas.length && !divididos
              ? `Crear ${nuevos} potrero${nuevos === 1 ? "" : "s"}`
              : `Importar ${elegidas.length} (${[
                  nuevos && `${nuevos} nuevo${nuevos === 1 ? "" : "s"}${divididos ? `, ${divididos} por división` : ""}`,
                  actualizados && `${actualizados} actualizado${actualizados === 1 ? "" : "s"}`,
                  unidos && `${unidos} unido${unidos === 1 ? "" : "s"}`,
                  zonas && `${zonas} no pastoreable${zonas === 1 ? "" : "s"}`,
                ]
                  .filter(Boolean)
                  .join(", ")})`}
        </button>
      </div>
    </div>
  );
}
