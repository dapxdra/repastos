import Link from "next/link";
import { sql } from "drizzle-orm";
import { GitCompareArrows, History, Leaf, ListChecks, TrendingUp } from "lucide-react";
import { db } from "@/db";
import { requireOrg } from "@/lib/tenant";
import { modulosDeOrg, potrerosConForraje, type PotreroForraje } from "@/lib/consultas";
import { CATEGORIAS_LOTE, KG_POR_UA, diasEntre, fechaCortaCR, fechaISOEnCR, formatArea, formatColones, formatNum, hoyCR, plural, porUnidadTasa, sumarDias, unidadTasa, type CategoriaLote } from "@/lib/dominio";
import { PRIORIDADES } from "@/lib/forraje";
import { Card, EstadoBadge, PageHeader, Tabla, Vacio } from "@/components/ui";
import { GraficaLineas } from "@/components/grafica-lineas";

export const metadata = { title: "Comparar potreros" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERIODOS = [30, 90, 180, 365] as const;
/** Máximo de potreros a la vez: los colores de la gráfica se distinguen bien hasta 8 */
const MAX = 8;

type Pastoreo = { potrero_id: string; entrada: string; salida: string | null; cabezas: number | null; peso: string | null; categoria: string; lote: string; estado_salida: string | null; altura_salida_cm: string | null };
type Aforo = { potrero_id: string; fecha: string; kg: string };
type Aplicacion = { potrero_id: string; fecha: string; dosis: string; n: string | null; costo: string | null };
type Labor = { potrero_id: string; fecha: string; costo: string };

/** Fin de un pastoreo en ms (ahora si sigue abierto). */
const finMs = (salida: string | null) => (salida ? Date.parse(salida) : Date.now());

/** Cifras de un potrero en una ventana de fechas [desde, hasta]. */
function cifras(p: PotreroForraje, desde: string, hasta: string, d: { pastoreos: Pastoreo[]; aforos: Aforo[]; aplicaciones: Aplicacion[]; labores: Labor[] }) {
  const ahora = Date.now();
  const ps = d.pastoreos.filter((x) => x.potrero_id === p.id);
  const enVentana = ps.filter((x) => {
    const e = fechaISOEnCR(x.entrada);
    return e >= desde && e <= hasta;
  });
  const dias = (x: Pastoreo) => Math.max(0, ((x.salida ? Date.parse(x.salida) : Math.min(ahora, Date.parse(`${hasta}T23:59:59-06:00`))) - Date.parse(x.entrada)) / 86_400_000);
  // Descanso: de cada salida a la siguiente entrada, para las entradas dentro de la ventana
  const descansos: number[] = [];
  for (const x of enVentana) {
    const previo = [...ps].reverse().find((y) => y.salida && Date.parse(y.salida) <= Date.parse(x.entrada));
    if (previo) descansos.push((Date.parse(x.entrada) - Date.parse(previo.salida!)) / 86_400_000);
  }
  const area = p.areaUtilHa ?? 0;
  const uaDias = enVentana.reduce((s, x) => {
    const peso = x.peso ? Number(x.peso) : (CATEGORIAS_LOTE[x.categoria as CategoriaLote]?.pesoRef ?? 400);
    return s + ((x.cabezas ?? 0) * peso) / KG_POR_UA * dias(x);
  }, 0);
  const af = d.aforos.filter((x) => x.potrero_id === p.id && x.fecha >= desde && x.fecha <= hasta);
  const ap = d.aplicaciones.filter((x) => x.potrero_id === p.id && x.fecha >= desde && x.fecha <= hasta);
  const lb = d.labores.filter((x) => x.potrero_id === p.id && x.fecha >= desde && x.fecha <= hasta);
  const prom = (xs: number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
  return {
    pastoreos: enVentana.length,
    ocupacion: prom(enVentana.map(dias)),
    descanso: prom(descansos),
    cargaHa: area > 0 ? uaDias / area : null,
    aforoProm: prom(af.map((x) => Number(x.kg))),
    aforos: af.length,
    nHa: ap.reduce((s, x) => s + (Number(x.dosis) * Number(x.n ?? 0)) / 100, 0),
    costoInsumosHa: area > 0 ? ap.reduce((s, x) => s + Number(x.costo ?? 0), 0) / area : null,
    costoLaboresHa: area > 0 ? lb.reduce((s, x) => s + Number(x.costo), 0) / area : null,
  };
}

export default async function Comparar({ params, searchParams }: PageProps<"/app/[slug]/comparar">) {
  const { slug } = await params;
  const sp = (await searchParams) as { ids?: string | string[]; dias?: string };
  const { org } = await requireOrg(slug);
  const u = org.unidadArea;
  const ut = unidadTasa(u);
  const porU = (v: number | null) => (v == null ? null : porUnidadTasa(v, u));
  const hoy = hoyCR();
  const dias = PERIODOS.find((p) => String(p) === sp.dias) ?? 90;
  const desde = sumarDias(hoy, -dias + 1);
  const desdeAnterior = sumarDias(desde, -dias);

  const [{ potreros: todos }, modulos] = await Promise.all([potrerosConForraje(org.id), modulosDeOrg(org.id)]);
  const pedidos = [...new Set((Array.isArray(sp.ids) ? sp.ids : [sp.ids ?? ""]).flatMap((x) => x.split(",")).filter((x) => UUID.test(x)))];
  const elegidos = pedidos.map((id) => todos.find((p) => p.id === id)).filter((p): p is PotreroForraje => !!p).slice(0, MAX);
  const ids = elegidos.map((p) => p.id);
  const soloUno = elegidos.length === 1;

  let datos: { pastoreos: Pastoreo[]; aforos: Aforo[]; aplicaciones: Aplicacion[]; labores: Labor[] } = { pastoreos: [], aforos: [], aplicaciones: [], labores: [] };
  if (ids.length) {
    const lista = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
    // Desde el período anterior (para comparar un potrero consigo mismo) y un poco antes (descanso del primer ciclo)
    const inicio = sumarDias(soloUno ? desdeAnterior : desde, -120);
    const [pastoreos, aforos, aplicaciones, labores] = await Promise.all([
      db.execute<Pastoreo>(sql`
        select s.potrero_id, s.fecha_entrada::text as entrada, s.fecha_salida::text as salida, coalesce(s.cabezas, l.cabezas) as cabezas,
               l.peso_promedio_kg as peso, l.categoria, l.nombre as lote, s.estado_salida, s.altura_salida_cm
          from pastoreos s join lotes l on l.id = s.lote_id
         where s.org_id = ${org.id} and s.potrero_id in (${lista}) and coalesce(s.fecha_salida, now()) >= ${inicio}::date
         order by s.fecha_entrada`),
      db.execute<Aforo>(sql`select potrero_id, fecha::text as fecha, kg_ms_ha as kg from aforos where org_id = ${org.id} and potrero_id in (${lista}) and fecha >= ${inicio}::date order by fecha`),
      db.execute<Aplicacion>(sql`
        select a.potrero_id, a.fecha::text as fecha, a.dosis_por_ha as dosis, pr.n, a.costo_total as costo
          from aplicaciones a join productos pr on pr.id = a.producto_id
         where a.org_id = ${org.id} and a.potrero_id in (${lista}) and a.fecha >= ${inicio}::date`),
      db.execute<Labor>(sql`select potrero_id, fecha::text as fecha, costo from eventos where org_id = ${org.id} and potrero_id in (${lista}) and hecha and costo > 0 and fecha >= ${inicio}::date`),
    ]);
    datos = { pastoreos: pastoreos.rows, aforos: aforos.rows, aplicaciones: aplicaciones.rows, labores: labores.rows };
  }
  const c = new Map(elegidos.map((p) => [p.id, cifras(p, desde, hoy, datos)]));
  const color = (i: number) => (soloUno ? "var(--primary)" : `var(--serie-${i + 1})`);

  // Filas de la comparación: [etiqueta, ayuda, valor por potrero, ¿destacar el mayor?]
  type Fila = { k: string; ayuda: string; v: (p: PotreroForraje) => number | null; fmt: (n: number | null) => string; mayor?: boolean };
  const filas: Fila[] = [
    { k: "Área aprovechable", ayuda: "Área total menos bosque, caminos y otras áreas no pastoreables", v: (p) => p.areaUtilHa, fmt: (n) => formatArea(n, u) },
    { k: `Cobertura hoy (kg MS/${ut})`, ayuda: "Aforo automático de hoy", v: (p) => porU(p.est.cobertura), fmt: (n) => formatNum(n, 0), mayor: true },
    { k: `Crecimiento hoy (kg MS/${ut}/día)`, ayuda: "Según temperatura, agua del suelo, nitrógeno y calibración", v: (p) => porU(p.est.tasa), fmt: (n) => formatNum(n, 0), mayor: true },
    { k: "Días para estar listo", ayuda: "Según la predicción con el pronóstico del clima (0 = listo hoy)", v: (p) => p.pred.diasParaListo, fmt: (n) => (n == null ? "más de 60" : formatNum(n, 0)) },
    { k: "Pastoreos en el período", ayuda: "Entradas de ganado en el período elegido", v: (p) => c.get(p.id)!.pastoreos, fmt: (n) => formatNum(n, 0), mayor: true },
    { k: "Descanso promedio (días)", ayuda: "Días entre la salida del ganado y la siguiente entrada", v: (p) => c.get(p.id)!.descanso, fmt: (n) => formatNum(n, 0) },
    { k: "Ocupación promedio (días)", ayuda: "Días que estuvo el ganado en cada pastoreo", v: (p) => c.get(p.id)!.ocupacion, fmt: (n) => formatNum(n, 1) },
    { k: `Carga (UA-días/${ut})`, ayuda: "Unidades animales (450 kg) por días de pastoreo por área: cuánto pasto cosechó el ganado", v: (p) => porU(c.get(p.id)!.cargaHa), fmt: (n) => formatNum(n, 0), mayor: true },
    { k: `Aforo promedio (kg MS/${ut})`, ayuda: "Promedio de los aforos medidos en el período", v: (p) => porU(c.get(p.id)!.aforoProm), fmt: (n) => formatNum(n, 0), mayor: true },
    { k: `Nitrógeno aplicado (kg N/${ut})`, ayuda: "Según la composición de los abonos aplicados", v: (p) => porU(c.get(p.id)!.nHa), fmt: (n) => formatNum(n, 0) },
    { k: `Insumos (₡/${ut})`, ayuda: "Costo de abonos, foliares y agroquímicos aplicados", v: (p) => porU(c.get(p.id)!.costoInsumosHa), fmt: (n) => formatColones(n) },
    { k: `Labores (₡/${ut})`, ayuda: "Costo de chapias, cercas, siembras y otras labores", v: (p) => porU(c.get(p.id)!.costoLaboresHa), fmt: (n) => formatColones(n) },
    { k: "Altitud (msnm)", ayuda: "Calculada de la zona del potrero en el mapa", v: (p) => p.altitudMsnm ?? p.est.contexto.altitudMsnm, fmt: (n) => formatNum(n, 0) },
  ];

  // Ciclos de un solo potrero
  const uno = soloUno ? elegidos[0] : null;
  const ciclos = uno
    ? datos.pastoreos
        .filter((x) => fechaISOEnCR(x.entrada) >= desdeAnterior)
        .map((x, i, xs) => {
          const todosP = datos.pastoreos;
          const k = todosP.indexOf(x);
          const previo = todosP.slice(0, k).reverse().find((y) => y.salida && Date.parse(y.salida) <= Date.parse(x.entrada));
          const entrada = fechaISOEnCR(x.entrada);
          const aforo = [...datos.aforos].reverse().find((a) => a.fecha <= entrada && diasEntre(a.fecha, entrada) <= 5);
          const ocup = (finMs(x.salida) - Date.parse(x.entrada)) / 86_400_000;
          const peso = x.peso ? Number(x.peso) : (CATEGORIAS_LOTE[x.categoria as CategoriaLote]?.pesoRef ?? 400);
          return {
            n: i,
            entrada,
            salida: x.salida ? fechaISOEnCR(x.salida) : null,
            lote: x.lote,
            cabezas: x.cabezas,
            ocup,
            descanso: previo ? (Date.parse(x.entrada) - Date.parse(previo.salida!)) / 86_400_000 : null,
            cargaHa: uno.areaUtilHa ? (((x.cabezas ?? 0) * peso) / KG_POR_UA) * ocup / uno.areaUtilHa : null,
            aforo: aforo ? Number(aforo.kg) : null,
            residuo: x.altura_salida_cm ? `${formatNum(Number(x.altura_salida_cm), 0)} cm` : x.estado_salida === "alto" ? "Quedó alto" : x.estado_salida === "pelado" ? "Pelado" : x.estado_salida === "bien" ? "Bien" : "—",
            periodo: entrada >= desde ? "actual" : "anterior",
            ultimo: i === xs.length - 1,
          };
        })
    : [];
  const actual = uno ? cifras(uno, desde, hoy, datos) : null;
  const anterior = uno ? cifras(uno, desdeAnterior, sumarDias(desde, -1), datos) : null;

  const grupos = [...modulos.map((m) => ({ id: m.id, nombre: m.nombre, color: m.color })), { id: null, nombre: "Sin módulo", color: "#9aa3a8" }]
    .map((g) => ({ ...g, items: todos.filter((p) => (p.moduloId ?? null) === g.id) }))
    .filter((g) => g.items.length);

  return (
    <>
      <PageHeader
        titulo="Comparar potreros"
        descripcion="Pon lado a lado varios potreros (cobertura, crecimiento, descanso, carga y costos), o elige uno solo para comparar sus ciclos de pastoreo y este período contra el anterior."
      />

      <form method="get" className="card card-pad mb-4" aria-label="Elegir potreros y período">
        <div className="flex flex-wrap items-end gap-3">
          <label className="field">
            <span className="label">Período</span>
            <select name="dias" defaultValue={String(dias)} className="input w-52">
              {PERIODOS.map((p) => <option key={p} value={p}>Últimos {p} días</option>)}
            </select>
          </label>
          <button type="submit" className="btn" data-tip={`Elige 1 potrero para ver sus ciclos, o de 2 a ${MAX} para compararlos`}>
            <GitCompareArrows className="size-4" aria-hidden /> Comparar
          </button>
          <span className="text-sm text-muted">{elegidos.length ? plural(elegidos.length, "potrero elegido", "potreros elegidos") : `Marca de 1 a ${MAX} potreros`}</span>
        </div>
        <details className="mt-3" open={!elegidos.length}>
          <summary className="cursor-pointer text-sm font-semibold text-primary">Elegir potreros</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {grupos.map((g) => (
              <fieldset key={g.id ?? "sin"}>
                <legend className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-muted">
                  <span className="size-2.5 rounded-sm ring-1 ring-black/15" style={{ background: g.color }} aria-hidden />
                  {g.nombre}
                </legend>
                <div className="flex flex-wrap gap-1.5">
                  {g.items.map((p) => (
                    <label key={p.id} className="chip min-h-8 cursor-pointer bg-surface-2 px-2.5 text-foreground has-[:checked]:bg-primary has-[:checked]:text-on-primary">
                      <input type="checkbox" name="ids" value={p.id} defaultChecked={ids.includes(p.id)} className="sr-only" />
                      {p.nombre}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
        </details>
        {pedidos.length > MAX && <p className="mt-2 text-sm text-warning">Se comparan los primeros {MAX}; quita algunos para ver otros.</p>}
      </form>

      {elegidos.length === 0 ? (
        <Vacio icono={GitCompareArrows} titulo="Elige qué comparar" texto={`Marca de 2 a ${MAX} potreros para compararlos entre sí, o uno solo para ver sus ciclos de pastoreo. También puedes seleccionarlos en el mapa o en la lista de potreros.`} />
      ) : (
        <>
          <Card
            titulo={soloUno ? `${elegidos[0].nombre}: próximos 45 días` : "Cobertura proyectada, próximos 45 días"}
            icono={TrendingUp}
            ayuda="Predicción de la cobertura con el pronóstico del clima y la estacionalidad. Pasa el mouse para ver los valores de cada fecha"
          >
            <GraficaLineas
              series={elegidos.map((p, i) => ({ id: p.id, nombre: p.nombre, color: color(i), puntos: p.pred.curva.slice(0, 46).map((x) => ({ fecha: x.fecha, valor: porU(x.kg) })) }))}
              referencias={soloUno ? [{ valor: porU(elegidos[0].est.parametros.entrada)!, etiqueta: "Entrada ideal" }] : []}
              unidad={`kg MS/${ut}`}
              descripcion={`Cobertura proyectada para ${elegidos.map((p) => p.nombre).join(", ")} en los próximos 45 días. Los valores están en la tabla.`}
            />
          </Card>

          <Card titulo={soloUno ? "Este período contra el anterior" : `Lado a lado · últimos ${dias} días`} icono={ListChecks} className="mt-4" ayuda="Los costos y la carga son por unidad de área aprovechable, para comparar potreros de distinto tamaño">
            {soloUno && actual && anterior ? (
              <Tabla>
                <thead>
                  <tr>
                    <th>Cifra</th>
                    <th className="text-right">Últimos {dias} días</th>
                    <th className="text-right">{dias} días anteriores</th>
                    <th className="text-right">Cambio</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ["Pastoreos", actual.pastoreos, anterior.pastoreos, 0],
                      ["Descanso promedio (días)", actual.descanso, anterior.descanso, 0],
                      ["Ocupación promedio (días)", actual.ocupacion, anterior.ocupacion, 1],
                      [`Carga (UA-días/${ut})`, porU(actual.cargaHa), porU(anterior.cargaHa), 0],
                      [`Aforo promedio (kg MS/${ut})`, porU(actual.aforoProm), porU(anterior.aforoProm), 0],
                      [`Nitrógeno (kg N/${ut})`, porU(actual.nHa), porU(anterior.nHa), 0],
                      [`Insumos (₡/${ut})`, porU(actual.costoInsumosHa), porU(anterior.costoInsumosHa), -1],
                      [`Labores (₡/${ut})`, porU(actual.costoLaboresHa), porU(anterior.costoLaboresHa), -1],
                    ] as [string, number | null, number | null, number][]
                  ).map(([k, a, b, dec]) => {
                    const f = (n: number | null) => (dec < 0 ? formatColones(n) : formatNum(n, dec));
                    const dif = a != null && b != null ? a - b : null;
                    return (
                      <tr key={k}>
                        <td className="font-medium">{k}</td>
                        <td className="num text-right font-semibold">{f(a)}</td>
                        <td className="num text-right text-muted">{f(b)}</td>
                        <td className="num text-right">{dif == null || Math.abs(dif) < 1e-9 ? "—" : `${dif > 0 ? "▲ +" : "▼ −"}${dec < 0 ? formatColones(Math.abs(dif)) : formatNum(Math.abs(dif), Math.max(0, dec))}`}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </Tabla>
            ) : (
              <Tabla>
                <thead>
                  <tr>
                    <th>Cifra</th>
                    {elegidos.map((p, i) => (
                      <th key={p.id} className="text-right">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-0.5 w-3 rounded-full" style={{ background: color(i) }} aria-hidden />
                          <Link href={`/app/${slug}/potreros/${p.id}`} className="hover:text-primary">{p.nombre}</Link>
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="font-medium">Estado</td>
                    {elegidos.map((p) => <td key={p.id} className="text-right"><EstadoBadge estado={p.estado} /></td>)}
                  </tr>
                  <tr>
                    <td className="font-medium">Pasto</td>
                    {elegidos.map((p) => <td key={p.id} className="text-right text-xs">{p.tipoPasto ?? "—"}</td>)}
                  </tr>
                  <tr>
                    <td className="font-medium">Prioridad</td>
                    {elegidos.map((p) => (
                      <td key={p.id} className="text-right text-xs" data-tip={PRIORIDADES[p.prioridad].descripcion}>
                        <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full" style={{ background: PRIORIDADES[p.prioridad].color }} aria-hidden />{PRIORIDADES[p.prioridad].label}</span>
                      </td>
                    ))}
                  </tr>
                  {filas.map((f) => {
                    const vals = elegidos.map((p) => f.v(p));
                    const nums = vals.filter((x): x is number => x != null);
                    // Se destaca el más alto solo si no empatan todos
                    const max = f.mayor && nums.length > 1 && Math.min(...nums) !== Math.max(...nums) ? Math.max(...nums) : null;
                    return (
                      <tr key={f.k}>
                        <td className="font-medium" data-tip={f.ayuda}>{f.k}</td>
                        {vals.map((x, i) => {
                          const top = max != null && x != null && x === max && max > 0 && elegidos.length > 1;
                          return (
                            <td key={elegidos[i].id} className={`num text-right ${top ? "font-bold text-primary" : ""}`} data-tip={top ? "El más alto de la comparación" : undefined}>
                              {top && <span aria-hidden>▲ </span>}
                              {f.fmt(x)}
                              {top && <span className="sr-only"> (el más alto)</span>}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </Tabla>
            )}
          </Card>

          {uno && (
            <Card titulo={`Ciclos de pastoreo de ${uno.nombre}`} icono={History} className="mt-4" ayuda="Cada entrada del ganado desde el período anterior: cuánto descansó antes, cuánto estuvo el ganado, cuánto pasto había y cómo quedó">
              {ciclos.length === 0 ? (
                <p className="text-sm text-muted">Sin pastoreos en los últimos {dias * 2} días.</p>
              ) : (
                <>
                  {ciclos.filter((x) => x.descanso != null).length > 1 && (
                    <div className="mb-4">
                      <GraficaLineas
                        series={[{ id: "descanso", nombre: "Descanso", color: "var(--primary)", puntos: ciclos.filter((x) => x.descanso != null).map((x) => ({ fecha: x.entrada, valor: Math.round(x.descanso!) })) }]}
                        referencias={[{ valor: uno.diasDescansoObjetivo, etiqueta: `Objetivo: ${uno.diasDescansoObjetivo} días` }]}
                        unidad="días de descanso"
                        descripcion={`Días de descanso antes de cada pastoreo de ${uno.nombre}, con el objetivo de ${uno.diasDescansoObjetivo} días. Los valores están en la tabla.`}
                        alto={180}
                      />
                    </div>
                  )}
                  <Tabla>
                    <thead>
                      <tr>
                        <th>Entrada</th>
                        <th>Salida</th>
                        <th>Lote</th>
                        <th className="text-right" data-tip="Días desde la salida anterior">Descanso</th>
                        <th className="text-right" data-tip="Días con ganado">Ocupación</th>
                        <th className="text-right" data-tip={`Aforo medido hasta 5 días antes de entrar (kg MS/${ut})`}>Aforo al entrar</th>
                        <th className="text-right" data-tip={`UA-días por ${ut}`}>Carga</th>
                        <th data-tip="Cómo quedó el potrero al sacar el ganado">Residuo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...ciclos].reverse().map((x) => (
                        <tr key={`${x.entrada}-${x.n}`} className={x.periodo === "anterior" ? "text-muted" : ""}>
                          <td className="num">{fechaCortaCR(x.entrada)}</td>
                          <td className="num">{x.salida ? fechaCortaCR(x.salida) : <span className="text-sky">En curso</span>}</td>
                          <td>{x.lote} <span className="text-xs text-muted">({x.cabezas ?? "?"} cab.)</span></td>
                          <td className={`num text-right ${x.descanso != null && x.descanso < uno.diasDescansoObjetivo ? "text-warning" : ""}`}>{x.descanso == null ? "—" : `${formatNum(x.descanso, 0)} d`}</td>
                          <td className="num text-right">{formatNum(x.ocup, 1)} d</td>
                          <td className="num text-right">{formatNum(porU(x.aforo), 0)}</td>
                          <td className="num text-right">{formatNum(porU(x.cargaHa), 0)}</td>
                          <td className="text-xs">{x.residuo}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Tabla>
                  <p className="hint mt-2">En gris, los ciclos del período anterior. Descanso en naranja: menos que el objetivo de {uno.diasDescansoObjetivo} días.</p>
                </>
              )}
            </Card>
          )}

          {!soloUno && (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-muted">
              <Leaf className="size-3.5" aria-hidden /> Elige un solo potrero para ver sus ciclos y compararlo consigo mismo.
            </p>
          )}
        </>
      )}
    </>
  );
}
