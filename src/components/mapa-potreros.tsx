"use client";
import "maplibre-gl/dist/maplibre-gl.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Map as MLMap, Marker, GeoJSONSource, FilterSpecification } from "maplibre-gl";
import type { TerraDraw } from "terra-draw";
import turfArea from "@turf/area";
import {
  PenLine,
  X,
  Undo2,
  Layers,
  ArrowRight,
  Check,
  FileUp,
  CheckCircle2,
  Trees,
  Trash2,
  Paintbrush,
  SquareDashedMousePointer,
  VectorSquare,
  GitCompareArrows,
  Mountain,
  CalendarCheck,
} from "lucide-react";
import { ESTADOS, TIPOS_ZONA, TIPOS_ZONA_IDS, fechaCortaCR, formatArea, formatNum, plural, type EstadoPotrero, type TipoZona, type UnidadArea } from "@/lib/dominio";
import { ActionForm, BotonAccion, Field, Submit } from "@/components/forms";
import { ModuloChip } from "@/components/ui";
import { SelectorPasto, type OpcionPasto } from "@/components/selector-pasto";
import type { Resultado } from "@/lib/acciones";
import { ErrorMapa, FORMATOS_MAPA, leerArchivoMapa, type PoligonoImportado } from "@/lib/importar-mapa";
import { PanelImportar, filasIniciales, formaFila, type FilaImport } from "@/components/panel-importar";
import { ANCHO_DEFECTO, ANCHO_MAX_M, ANCHO_MIN_M, franja, longitudM } from "@/lib/franja";
import { PRIORIDADES, type Prioridad } from "@/lib/forraje";

export type ColorPor = "estado" | "modulo" | "prioridad";
const ORDEN_PRIORIDAD: Prioridad[] = ["pasado", "pastorear", "pronto", "esperar", "bloqueado", "ocupado", "sin_datos"];

type Poligono = { type: "Polygon"; coordinates: number[][][] };

export type PotreroMapa = {
  id: string;
  nombre: string;
  fincaNombre: string;
  estado: EstadoPotrero;
  areaHa: number | null;
  /** Área sin bosque, caminos ni otras áreas no pastoreables */
  areaUtilHa: number | null;
  tipoPasto: string | null;
  geometria: Poligono | null;
  detalle: string;
  modulo: ModuloMapa | null;
  /** Prioridad de pastoreo según el modelo de forraje */
  prioridad: Prioridad;
  /** Cobertura estimada hoy (kg MS/ha) */
  cobertura: number | null;
  /** Altitud propia (msnm), calculada de la zona del mapa */
  altitudMsnm: number | null;
  diasDescanso: number;
  diasOcupacion: number;
  /** Predicción: cuándo estará en su punto y cuándo se pasa (YYYY-MM-DD) */
  listoEl: string | null;
  pasaEl: string | null;
};

/** Área no pastoreable (bosque, camino, agua, instalaciones…) */
export type ZonaMapa = {
  id: string;
  nombre: string;
  tipo: TipoZona;
  areaHa: number;
  geometria: Poligono;
  fincaNombre: string;
  /** Solo si es una franja trazada sobre una línea (camino, quebrada…) */
  anchoM: number | null;
  largoM: number | null;
};

const anchoOk = (n: number) => Number.isFinite(n) && n >= ANCHO_MIN_M && n <= ANCHO_MAX_M;

export type ModuloMapa = { id: string; nombre: string; color: string };
const SIN_MODULO = "#9aa3a8";

type Props = {
  slug: string;
  unidad: UnidadArea;
  potreros: PotreroMapa[];
  fincas: { id: string; nombre: string }[];
  modulos: ModuloMapa[];
  zonas: ZonaMapa[];
  editable: boolean;
  crearPotrero: (p: Resultado, fd: FormData) => Promise<Resultado>;
  guardarGeometria: (potreroId: string, geojson: string) => Promise<Resultado>;
  importarPotreros: (payload: string) => Promise<Resultado>;
  crearZona: (p: Resultado, fd: FormData) => Promise<Resultado>;
  actualizarZona: (zonaId: string, p: Resultado, fd: FormData) => Promise<Resultado>;
  guardarGeometriaZona: (zonaId: string, geojson: string) => Promise<Resultado>;
  eliminarZona: (zonaId: string, p: Resultado) => Promise<Resultado>;
  /** Guarda lo pintado en modo «Asignar módulos»: JSON [{ potreroId, moduloId | null }] */
  asignarModulos?: (payload: string) => Promise<Resultado>;
  /** Abre el mapa directamente en modo «Asignar módulos» */
  asignarInicial?: boolean;
  alto?: string;
  colorInicial?: ColorPor;
  /** Lista de tipos de pasto y cómo agregar uno nuevo */
  tiposPasto: OpcionPasto[];
  guardarTipoPasto?: (payload: string) => Promise<Resultado>;
  /** Cambios a varios potreros seleccionados: JSON { ids, tipoPasto?, moduloId?, diasDescanso?, diasOcupacion? } */
  editarPotreros?: (payload: string) => Promise<Resultado>;
  /** Abre el mapa con estos potreros seleccionados */
  seleccionInicial?: string[];
  hoy: string;
};

/** Texto corto de la predicción de un potrero. */
function textoPrediccion(p: Pick<PotreroMapa, "listoEl" | "pasaEl">, hoy: string) {
  if (p.pasaEl && p.pasaEl <= hoy) return "Pasándose: pastorear ya o cortar";
  if (p.listoEl === hoy) return `Listo hoy${p.pasaEl ? ` · se pasa el ${fechaCortaCR(p.pasaEl)}` : ""}`;
  if (p.listoEl) return `Listo el ${fechaCortaCR(p.listoEl)}${p.pasaEl ? ` · se pasa el ${fechaCortaCR(p.pasaEl)}` : ""}`;
  return "Sin fecha: registra un aforo o un pastoreo";
}

const TILES =
  process.env.NEXT_PUBLIC_SATELLITE_TILES ??
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const ATRIBUCION = process.env.NEXT_PUBLIC_SATELLITE_ATTRIBUTION ?? "Imágenes © Esri, Maxar, Earthstar Geographics";
/** Centro de Costa Rica */
const CENTRO_CR: [number, number] = [-84.1, 9.85];

function bboxDe(potreros: { geometria: Poligono | null }[]): [number, number, number, number] | null {
  const pts = potreros.flatMap((p) => p.geometria?.coordinates[0] ?? []);
  if (!pts.length) return null;
  const xs = pts.map((c) => c[0]);
  const ys = pts.map((c) => c[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function centroide(g: Poligono): [number, number] {
  const ring = g.coordinates[0].slice(0, -1);
  const x = ring.reduce((s, c) => s + c[0], 0) / ring.length;
  const y = ring.reduce((s, c) => s + c[1], 0) / ring.length;
  return [x, y];
}

function colorDe(p: PotreroMapa, modo: ColorPor) {
  if (modo === "modulo") return p.modulo?.color ?? SIN_MODULO;
  if (modo === "prioridad") return PRIORIDADES[p.prioridad].color;
  return ESTADOS[p.estado].color;
}

function bboxCoords(coords: number[][]): [number, number, number, number] {
  const xs = coords.map((c) => c[0]);
  const ys = coords.map((c) => c[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function MapaPotreros({
  colorInicial = "estado",
  slug,
  unidad,
  potreros,
  fincas,
  modulos,
  zonas,
  editable,
  crearPotrero,
  guardarGeometria,
  importarPotreros,
  crearZona,
  actualizarZona,
  guardarGeometriaZona,
  eliminarZona,
  asignarModulos,
  asignarInicial = false,
  alto = "h-[calc(100dvh-14rem)] lg:h-[calc(100dvh-11rem)]",
  tiposPasto,
  guardarTipoPasto,
  editarPotreros,
  seleccionInicial = [],
  hoy,
}: Props) {
  const router = useRouter();
  const contenedor = useRef<HTMLDivElement>(null);
  const mapa = useRef<MLMap | null>(null);
  const draw = useRef<TerraDraw | null>(null);
  const marcadores = useRef<Marker[]>([]);
  const [listo, setListo] = useState(false);
  const [seleccion, setSeleccion] = useState<string | null>(null);
  const [zonaSel, setZonaSel] = useState<string | null>(null);
  /** Qué se está creando con el trazo nuevo */
  const [tipoTrazo, setTipoTrazo] = useState<"potrero" | "zona">("potrero");
  /** "nuevo" = dibujando algo nuevo; id = redibujando ese potrero o área */
  const [dibujando, setDibujando] = useState<null | "nuevo" | string>(null);
  const [trazo, setTrazo] = useState<Poligono | null>(null);
  /** Área cerrada (potrero, bosque) o línea con ancho (camino, quebrada) */
  const [forma, setForma] = useState<"area" | "linea">("area");
  const [eje, setEje] = useState<number[][] | null>(null);
  const [ancho, setAncho] = useState(String(ANCHO_DEFECTO.camino));
  const [tipoLinea, setTipoLinea] = useState<TipoZona>("camino");
  const anchoRef = useRef(ANCHO_DEFECTO.camino);
  const [guardandoLimite, setGuardandoLimite] = useState<string | null>(null);
  // Importación de archivos de mapas
  const inputArchivo = useRef<HTMLInputElement>(null);
  const marcadoresImport = useRef<Marker[]>([]);
  const importando = useRef(false);
  const [lectura, setLectura] = useState<{ archivo: string; poligonos: PoligonoImportado[]; avisos: string[] } | null>(null);
  const [filas, setFilas] = useState<FilaImport[]>([]);
  const [leyendo, setLeyendo] = useState(false);
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);
  const puedeAsignar = editable && !!asignarModulos && modulos.length > 0;
  const [colorPor, setColorPor] = useState<ColorPor>(
    asignarInicial && puedeAsignar ? "modulo" : colorInicial === "modulo" && modulos.length === 0 ? "estado" : colorInicial,
  );

  // ── Modo «Asignar módulos»: se elige un módulo (pincel) y se tocan los potreros en el mapa ──
  const [asignando, setAsignando] = useState(asignarInicial && puedeAsignar);
  /** Módulo con el que se pinta; null = quitar el módulo */
  const [pincel, setPincel] = useState<string | null>(modulos[0]?.id ?? null);
  /** Cambios sin guardar: potreroId → moduloId (null = sin módulo) */
  const [cambios, setCambios] = useState<Record<string, string | null>>({});
  /** Para «Deshacer»: valor previo de cada toque (undefined = no tenía cambio pendiente) */
  const [historial, setHistorial] = useState<{ id: string; previo: string | null | undefined }[]>([]);
  const [guardandoMods, setGuardandoMods] = useState(false);
  const colorAntes = useRef<ColorPor>("estado");
  const modPorId = useMemo(() => new Map(modulos.map((m) => [m.id, m])), [modulos]);
  // Solo cuentan los cambios que siguen siendo distintos de lo guardado (tras guardar y refrescar se vacían solos).
  const pendientes = useMemo(() => {
    const original = new Map(potreros.map((p) => [p.id, p.modulo?.id ?? null]));
    return Object.fromEntries(Object.entries(cambios).filter(([id, m]) => original.has(id) && original.get(id) !== m));
  }, [cambios, potreros]);
  const nPendientes = Object.keys(pendientes).length;
  const moduloDe = useCallback(
    (p: PotreroMapa): ModuloMapa | null => (p.id in pendientes ? (pendientes[p.id] ? modPorId.get(pendientes[p.id]!) ?? null : null) : p.modulo),
    [pendientes, modPorId],
  );
  const colorEf = useCallback(
    (p: PotreroMapa, modo: ColorPor) => (modo === "modulo" ? moduloDe(p)?.color ?? SIN_MODULO : colorDe(p, modo)),
    [moduloDe],
  );

  // ── Selección múltiple: «Seleccionar varios», Shift/Ctrl + clic o Shift + arrastrar un rectángulo ──
  const [seleccionados, setSeleccionados] = useState<string[]>(seleccionInicial);
  const [modoMulti, setModoMulti] = useState(seleccionInicial.length > 0);
  const multiActivo = modoMulti || seleccionados.length > 0;
  const multiRef = useRef(multiActivo);
  const seleccionRef = useRef(seleccion);
  useEffect(() => {
    multiRef.current = multiActivo;
    seleccionRef.current = seleccion;
  }, [multiActivo, seleccion]);
  const alternar = useCallback((id: string) => {
    setSeleccionados((s) => {
      // Al empezar con Shift + clic, el potrero que estaba abierto entra a la selección
      const base = s.length === 0 && seleccionRef.current && seleccionRef.current !== id ? [seleccionRef.current] : s;
      return base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
    });
    setModoMulti(true);
    setSeleccion(null);
    setZonaSel(null);
  }, []);
  const sumarIds = useCallback((ids: string[]) => {
    setSeleccionados((s) => [...new Set([...s, ...ids])]);
    setModoMulti(true);
    setSeleccion(null);
    setZonaSel(null);
  }, []);
  const alternarRef = useRef(alternar);
  const sumarRef = useRef(sumarIds);
  useEffect(() => {
    alternarRef.current = alternar;
    sumarRef.current = sumarIds;
  }, [alternar, sumarIds]);
  const salirMulti = useCallback(() => {
    setSeleccionados([]);
    setModoMulti(false);
  }, []);
  // Cambios masivos sobre la selección («__igual» = no cambiar)
  const [masPasto, setMasPasto] = useState("__igual");
  const [masModulo, setMasModulo] = useState("__igual");
  const [masDescanso, setMasDescanso] = useState("");
  const [masOcupacion, setMasOcupacion] = useState("");
  const [guardandoMas, setGuardandoMas] = useState(false);

  // ── Edición del límite punto a punto (arrastrar vértices) ──
  const [editando, setEditando] = useState(false);
  const edicionId = useRef<string | null>(null);

  const conGeo = useMemo(() => potreros.filter((p) => p.geometria), [potreros]);
  const existentesImport = useMemo(() => potreros.map((p) => ({ id: p.id, nombre: p.nombre, geometria: p.geometria, areaHa: p.areaHa })), [potreros]);
  const sinGeo = useMemo(() => potreros.filter((p) => !p.geometria), [potreros]);
  const sel = potreros.find((p) => p.id === seleccion) ?? null;
  const zSel = zonas.find((z) => z.id === zonaSel) ?? null;
  const tiposPresentes = TIPOS_ZONA_IDS.filter((t) => zonas.some((z) => z.tipo === t));

  const geoZonas = useMemo(
    () => ({
      type: "FeatureCollection" as const,
      features: zonas.map((z) => ({
        type: "Feature" as const,
        id: z.id,
        geometry: z.geometria,
        properties: { id: z.id, color: TIPOS_ZONA[z.tipo].color },
      })),
    }),
    [zonas],
  );

  const geojson = useMemo(
    () => ({
      type: "FeatureCollection" as const,
      features: conGeo.map((p) => ({
        type: "Feature" as const,
        id: p.id,
        geometry: p.geometria!,
        properties: { id: p.id, color: colorEf(p, colorPor), cambio: asignando && p.id in pendientes },
      })),
    }),
    [conGeo, colorPor, colorEf, asignando, pendientes],
  );

  // Refs para el manejador de clics del mapa (se registra una sola vez al cargar).
  const asignandoRef = useRef(asignando);
  const pintarRef = useRef<(id: string) => void>(() => {});
  useEffect(() => {
    asignandoRef.current = asignando;
  }, [asignando]);

  /** Pinta un potrero con el módulo elegido; tocarlo otra vez con el mismo pincel lo devuelve a como estaba. */
  const pintar = useCallback(
    (id: string) => {
      const p = potreros.find((x) => x.id === id);
      if (!p) return;
      const original = p.modulo?.id ?? null;
      const actual = id in pendientes ? pendientes[id] : original;
      const destino = actual === pincel ? original : pincel;
      if (destino === actual) return;
      setHistorial((h) => [...h, { id, previo: id in pendientes ? pendientes[id] : undefined }]);
      setCambios(() => {
        const n = { ...pendientes };
        if (destino === original) delete n[id];
        else n[id] = destino;
        return n;
      });
    },
    [potreros, pendientes, pincel],
  );
  useEffect(() => {
    pintarRef.current = pintar;
  }, [pintar]);

  const deshacer = useCallback(() => {
    const ultimo = historial.at(-1);
    if (!ultimo) return;
    setHistorial((h) => h.slice(0, -1));
    setCambios(() => {
      const n = { ...pendientes };
      if (ultimo.previo === undefined) delete n[ultimo.id];
      else n[ultimo.id] = ultimo.previo;
      return n;
    });
  }, [historial, pendientes]);

  const entrarAsignar = () => {
    colorAntes.current = colorPor;
    setColorPor("modulo");
    setSeleccion(null);
    setZonaSel(null);
    setAviso(null);
    setAsignando(true);
  };

  const salirAsignar = useCallback(() => {
    if (nPendientes > 0 && !confirm(`Tienes ${plural(nPendientes, "cambio")} sin guardar. ¿Descartarlos?`)) return;
    setCambios({});
    setHistorial([]);
    setAsignando(false);
    setColorPor(colorAntes.current);
  }, [nPendientes]);

  async function guardarModulos() {
    if (!asignarModulos || nPendientes === 0) return;
    setGuardandoMods(true);
    const r = await asignarModulos(JSON.stringify(Object.entries(pendientes).map(([potreroId, moduloId]) => ({ potreroId, moduloId }))));
    setGuardandoMods(false);
    if (r?.ok) {
      // Los cambios se quedan pintados hasta que llegan los datos nuevos; luego `pendientes` los descarta solo.
      setHistorial([]);
      setAviso({ tono: "ok", texto: r.mensaje ?? "Guardado" });
      router.refresh();
    } else setAviso({ tono: "error", texto: r?.error ?? "No se pudo guardar. Intenta de nuevo." });
  }

  async function guardarMasivo() {
    if (!editarPotreros || !seleccionados.length) return;
    const cambios: Record<string, unknown> = { ids: seleccionados };
    if (masPasto !== "__igual") cambios.tipoPasto = masPasto || null;
    if (masModulo !== "__igual") cambios.moduloId = masModulo || null;
    if (masDescanso.trim()) cambios.diasDescanso = Number(masDescanso);
    if (masOcupacion.trim()) cambios.diasOcupacion = Number(masOcupacion);
    if (Object.keys(cambios).length === 1) return setAviso({ tono: "error", texto: "Elige qué cambiar: tipo de pasto, módulo o días." });
    setGuardandoMas(true);
    const r = await editarPotreros(JSON.stringify(cambios));
    setGuardandoMas(false);
    if (r?.ok) {
      setAviso({ tono: "ok", texto: r.mensaje ?? "Guardado" });
      setMasPasto("__igual");
      setMasModulo("__igual");
      setMasDescanso("");
      setMasOcupacion("");
      router.refresh();
    } else setAviso({ tono: "error", texto: r?.error ?? "No se pudo guardar." });
  }

  // Esc sale de la selección múltiple
  useEffect(() => {
    if (!multiActivo) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
      if (e.key === "Escape") salirMulti();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [multiActivo, salirMulti]);

  // Atajos: 1–9 eligen módulo, 0 = sin módulo, Ctrl+Z deshace, Esc sale.
  useEffect(() => {
    if (!asignando) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        deshacer();
      } else if (e.key === "Escape") salirAsignar();
      else if (e.key === "0") setPincel(null);
      else if (/^[1-9]$/.test(e.key) && modulos[Number(e.key) - 1]) setPincel(modulos[Number(e.key) - 1].id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [asignando, deshacer, salirAsignar, modulos]);

  // Avisa antes de salir de la página con cambios sin guardar.
  useEffect(() => {
    if (nPendientes === 0) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [nPendientes]);

  // Inicializa el mapa una sola vez (MapLibre y Terra Draw se cargan solo en el navegador).
  useEffect(() => {
    let cancelado = false;
    (async () => {
      const maplibregl = await import("maplibre-gl");
      const { TerraDraw, TerraDrawPolygonMode, TerraDrawLineStringMode, TerraDrawSelectMode } = await import("terra-draw");
      const { TerraDrawMapLibreGLAdapter } = await import("terra-draw-maplibre-gl-adapter");
      if (cancelado || !contenedor.current) return;
      // Worker servido desde public/ (lo copia scripts/copiar-worker-mapa.mjs en dev/build)
      maplibregl.setWorkerUrl(new URL("/maplibre/maplibre-gl-worker.mjs", window.location.origin).href);
      const bb = bboxDe([...potreros, ...zonas]);
      const map = new maplibregl.Map({
        container: contenedor.current,
        style: {
          version: 8,
          sources: { sat: { type: "raster", tiles: [TILES], tileSize: 256, maxzoom: 19, attribution: ATRIBUCION } },
          layers: [{ id: "sat", type: "raster", source: "sat" }],
        },
        center: CENTRO_CR,
        zoom: 7,
        maxZoom: 19,
        attributionControl: { compact: true },
        ...(bb ? { bounds: bb, fitBoundsOptions: { padding: 48, maxZoom: 17 } } : {}),
      });
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
      map.addControl(
        new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true }),
        "top-right",
      );
      map.on("load", () => {
        map.addSource("potreros", { type: "geojson", data: { type: "FeatureCollection", features: [] }, promoteId: "id" });
        map.addLayer({
          id: "potreros-fill",
          type: "fill",
          source: "potreros",
          paint: {
            "fill-color": ["get", "color"],
            "fill-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 0.6, 0.38],
          },
        });
        map.addLayer({
          id: "potreros-line",
          type: "line",
          source: "potreros",
          paint: {
            // Blanco y más grueso: seleccionado, o pintado en «Asignar módulos» sin guardar
            "line-color": ["case", ["any", ["boolean", ["feature-state", "sel"], false], ["boolean", ["get", "cambio"], false]], "#ffffff", ["get", "color"]],
            "line-width": ["case", ["any", ["boolean", ["feature-state", "sel"], false], ["boolean", ["get", "cambio"], false]], 3, 2],
          },
        });
        map.addSource("zonas", { type: "geojson", data: { type: "FeatureCollection", features: [] }, promoteId: "id" });
        map.addLayer({
          id: "zonas-fill",
          type: "fill",
          source: "zonas",
          paint: {
            "fill-color": ["get", "color"],
            "fill-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 0.9, 0.72],
          },
        });
        map.addLayer({
          id: "zonas-line",
          type: "line",
          source: "zonas",
          paint: {
            "line-color": "#ffffff",
            "line-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 1, 0.9],
            "line-width": ["case", ["boolean", ["feature-state", "sel"], false], 3, 2],
            "line-dasharray": [3, 2],
          },
        });
        // Vista previa de la franja de una línea recién trazada
        map.addSource("franja", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
        map.addLayer({ id: "franja-fill", type: "fill", source: "franja", paint: { "fill-color": "#ffd166", "fill-opacity": 0.45 } });
        map.addLayer({ id: "franja-line", type: "line", source: "franja", paint: { "line-color": "#ffffff", "line-width": 1.5, "line-dasharray": [2, 1.5] } });
        map.addSource("importados", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
        map.addLayer({
          id: "importados-fill",
          type: "fill",
          source: "importados",
          paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "incluir"], 0.45, 0.08] },
        });
        map.addLayer({
          id: "importados-line",
          type: "line",
          source: "importados",
          paint: { "line-color": ["case", ["get", "incluir"], "#ffd166", "#ffffff"], "line-width": 2.5, "line-dasharray": [2, 1.5] },
        });
        // Tocar un polígono importado lo incluye o excluye
        map.on("click", "importados-fill", (e) => {
          const i = e.features?.[0]?.properties?.i as number | undefined;
          if (i != null) setFilas((fs) => fs.map((f, j) => (j === i ? { ...f, incluir: !f.incluir } : f)));
        });
        // Un toque elige el área no pastoreable si cae sobre ella; si no, el potrero de abajo
        map.on("click", (e) => {
          const modo = draw.current?.getMode();
          if (modo === "polygon" || modo === "linestring" || modo === "select" || importando.current) return;
          // Asignando módulos: el toque pinta el potrero (aunque tenga un bosque o camino encima)
          if (asignandoRef.current) {
            const id = map.queryRenderedFeatures(e.point, { layers: ["potreros-fill"] })[0]?.properties?.id as string | undefined;
            if (id) pintarRef.current(id);
            return;
          }
          const fs = map.queryRenderedFeatures(e.point, { layers: ["zonas-fill", "potreros-fill"] });
          const z = fs.find((x) => x.layer.id === "zonas-fill")?.properties?.id as string | undefined;
          const p = fs.find((x) => x.layer.id === "potreros-fill")?.properties?.id as string | undefined;
          // Selección múltiple: con el modo activo, o con Shift / Ctrl / Cmd + clic
          const oe = e.originalEvent as MouseEvent;
          if (multiRef.current || oe.shiftKey || oe.ctrlKey || oe.metaKey) {
            if (p) alternarRef.current(p);
            return;
          }
          if (z) {
            setZonaSel(z);
            setSeleccion(null);
          } else if (p) {
            setSeleccion(p);
            setZonaSel(null);
          }
        });
        for (const capa of ["potreros-fill", "zonas-fill"]) {
          map.on("mouseenter", capa, () => (map.getCanvas().style.cursor = "pointer"));
          map.on("mouseleave", capa, () => (map.getCanvas().style.cursor = ""));
        }

        // Shift + arrastrar: rectángulo que selecciona todos los potreros que toca (reemplaza el zoom con caja)
        map.boxZoom.disable();
        const lienzo = map.getCanvasContainer();
        const punto = (ev: MouseEvent) => {
          const r = lienzo.getBoundingClientRect();
          return new maplibregl.Point(ev.clientX - r.left - lienzo.clientLeft, ev.clientY - r.top - lienzo.clientTop);
        };
        lienzo.addEventListener(
          "mousedown",
          (ev) => {
            if (!ev.shiftKey || ev.button !== 0 || asignandoRef.current || importando.current || draw.current?.getMode() !== "static") return;
            ev.preventDefault();
            map.dragPan.disable();
            const inicio = punto(ev);
            let caja: HTMLDivElement | null = null;
            const mover = (m: MouseEvent) => {
              const p = punto(m);
              if (!caja) {
                caja = document.createElement("div");
                caja.className = "caja-seleccion";
                lienzo.appendChild(caja);
              }
              const [x0, x1, y0, y1] = [Math.min(inicio.x, p.x), Math.max(inicio.x, p.x), Math.min(inicio.y, p.y), Math.max(inicio.y, p.y)];
              caja.style.transform = `translate(${x0}px, ${y0}px)`;
              caja.style.width = `${x1 - x0}px`;
              caja.style.height = `${y1 - y0}px`;
            };
            const soltar = (u: MouseEvent) => {
              document.removeEventListener("mousemove", mover);
              document.removeEventListener("mouseup", soltar);
              map.dragPan.enable();
              if (!caja) return;
              (caja as HTMLDivElement).remove();
              const ids = map
                .queryRenderedFeatures([inicio, punto(u)], { layers: ["potreros-fill"] })
                .map((f) => f.properties?.id as string | undefined)
                .filter((x): x is string => !!x);
              if (ids.length) sumarRef.current([...new Set(ids)]);
            };
            document.addEventListener("mousemove", mover);
            document.addEventListener("mouseup", soltar);
          },
          true,
        );

        const td = new TerraDraw({
          adapter: new TerraDrawMapLibreGLAdapter({ map }),
          modes: [
            new TerraDrawPolygonMode({
              styles: { fillColor: "#ffd166", fillOpacity: 0.35, outlineColor: "#ffd166", outlineWidth: 3, closingPointColor: "#ffffff" },
            }),
            new TerraDrawLineStringMode({
              styles: { lineStringColor: "#ffd166", lineStringWidth: 3, closingPointColor: "#ffffff", coordinatePointColor: "#ffd166" },
            }),
            // Editar un límite existente: arrastrar vértices, agregar en los puntos medios, quitar con clic derecho
            new TerraDrawSelectMode({
              allowManualDeselection: false,
              keyEvents: { deselect: null, delete: null, rotate: null, scale: null },
              flags: {
                polygon: {
                  feature: {
                    draggable: false,
                    selfIntersectable: false,
                    coordinates: { draggable: true, midpoints: true, deletable: true },
                  },
                },
              },
              styles: {
                selectedPolygonColor: "#ffd166",
                selectedPolygonFillOpacity: 0.25,
                selectedPolygonOutlineColor: "#ffd166",
                selectedPolygonOutlineWidth: 3,
                selectionPointColor: "#ffffff",
                selectionPointOutlineColor: "#8a5f17",
                selectionPointWidth: 6,
                selectionPointOutlineWidth: 2,
                midPointColor: "#ffd166",
                midPointOutlineColor: "#ffffff",
                midPointWidth: 4,
              },
            }),
          ],
        });
        td.start();
        // Mientras se editan los vértices, el área se recalcula en cada movimiento
        td.on("change", (ids) => {
          const fid = edicionId.current;
          if (td.getMode() !== "select" || !fid || !ids.includes(fid)) return;
          const f = td.getSnapshotFeature(fid);
          if (f?.geometry.type === "Polygon") setTrazo(f.geometry as Poligono);
        });
        td.on("finish", (id, ctx) => {
          if (ctx?.mode === "select") return;
          const f = td.getSnapshotFeature(id);
          if (f?.geometry.type === "Polygon") {
            setEje(null);
            setTrazo(f.geometry as Poligono);
            td.setMode("static");
          } else if (f?.geometry.type === "LineString") {
            const cs = (f.geometry.coordinates as number[][]).map((c) => [c[0], c[1]]);
            setEje(cs);
            setTrazo(franja(cs, anchoRef.current));
            td.setMode("static");
          }
        });
        draw.current = td;
        mapa.current = map;
        setListo(true);
      });
    })();
    return () => {
      cancelado = true;
      draw.current?.stop();
      mapa.current?.remove();
      mapa.current = null;
      draw.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sincroniza polígonos y etiquetas cuando cambian los datos.
  useEffect(() => {
    const map = mapa.current;
    if (!listo || !map) return;
    (map.getSource("potreros") as GeoJSONSource).setData(geojson);
    marcadores.current.forEach((m) => m.remove());
    marcadores.current = [];
    // Al pintar se re-crean seguido: si llega otra actualización antes de cargar maplibre, esta se descarta.
    let cancelado = false;
    (async () => {
      const maplibregl = await import("maplibre-gl");
      if (cancelado) return;
      marcadores.current = conGeo.map((p) => {
        const el = document.createElement("div");
        el.className =
          "pointer-events-none rounded-md bg-surface/90 px-1.5 py-0.5 text-[11px] font-semibold text-foreground shadow backdrop-blur-sm whitespace-nowrap";
        el.textContent = p.nombre;
        if (asignando) {
          // Debajo del nombre, el módulo (o «Sin módulo»), para no depender solo del color
          const m = document.createElement("span");
          m.className = "block text-[10px] font-medium text-muted";
          m.textContent = moduloDe(p)?.nombre ?? "Sin módulo";
          el.append(m);
          el.classList.add("text-center");
        }
        return new maplibregl.Marker({ element: el }).setLngLat(centroide(p.geometria!)).addTo(map);
      });
    })();
    return () => {
      cancelado = true;
    };
  }, [listo, geojson, conGeo, asignando, moduloDe]);

  useEffect(() => {
    const map = mapa.current;
    if (!listo || !map) return;
    (map.getSource("zonas") as GeoJSONSource).setData(geoZonas);
  }, [listo, geoZonas]);

  useEffect(() => {
    const map = mapa.current;
    if (!listo || !map) return;
    zonas.forEach((z) => map.setFeatureState({ source: "zonas", id: z.id }, { sel: z.id === zonaSel }));
  }, [listo, zonaSel, zonas]);

  // Los colores de módulo son pastel (leyenda tipo QGIS): sobre el satélite necesitan más opacidad.
  useEffect(() => {
    const map = mapa.current;
    if (!listo || !map) return;
    const [sel, normal] = colorPor === "modulo" ? [0.8, 0.62] : [0.6, 0.38];
    map.setPaintProperty("potreros-fill", "fill-opacity", ["case", ["boolean", ["feature-state", "sel"], false], sel, normal]);
  }, [listo, colorPor]);

  // Resalta el potrero abierto y los de la selección múltiple.
  useEffect(() => {
    const map = mapa.current;
    if (!listo || !map) return;
    const marcados = new Set(seleccionados);
    conGeo.forEach((p) => map.setFeatureState({ source: "potreros", id: p.id }, { sel: p.id === seleccion || marcados.has(p.id) }));
  }, [listo, seleccion, seleccionados, conGeo]);

  /** Oculta (o vuelve a mostrar) el polígono guardado mientras se edita su copia. */
  const ocultarOriginal = useCallback((id: string | null) => {
    const map = mapa.current;
    if (!map) return;
    const filtro = id ? (["!=", ["get", "id"], id] as FilterSpecification) : null;
    for (const capa of ["potreros-fill", "potreros-line", "zonas-fill", "zonas-line"]) map.setFilter(capa, filtro);
  }, []);

  const fijarAncho = useCallback((txt: string, linea: number[][] | null) => {
    setAncho(txt);
    const n = Number(txt.replace(",", "."));
    if (!anchoOk(n)) return;
    anchoRef.current = n;
    if (linea) setTrazo(franja(linea, n));
  }, []);

  const empezarDibujo = useCallback(
    (modo: "nuevo" | string, f: "area" | "linea" = "area", anchoInicial?: number) => {
      draw.current?.clear();
      draw.current?.setMode(f === "linea" ? "linestring" : "polygon");
      edicionId.current = null;
      setEditando(false);
      ocultarOriginal(null);
      setTrazo(null);
      setEje(null);
      setForma(f);
      setDibujando(modo);
      if (anchoInicial != null) fijarAncho(String(anchoInicial), null);
      if (modo === "nuevo") {
        setSeleccion(null);
        setZonaSel(null);
        setTipoTrazo(f === "linea" ? "zona" : "potrero");
      }
    },
    [fijarAncho, ocultarOriginal],
  );

  const cancelarDibujo = useCallback(() => {
    draw.current?.clear();
    draw.current?.setMode("static");
    edicionId.current = null;
    setEditando(false);
    ocultarOriginal(null);
    setTrazo(null);
    setEje(null);
    setForma("area");
    setDibujando(null);
  }, [ocultarOriginal]);

  /** Edita el límite guardado de un potrero o área: sus vértices se arrastran y el área se recalcula en vivo. */
  const empezarEdicion = useCallback(
    (id: string, g: Poligono) => {
      const td = draw.current;
      if (!td) return;
      td.clear();
      td.setMode("static");
      const fid = crypto.randomUUID();
      // Solo el anillo exterior (los huecos se conservan al redibujar, no al editar punto a punto), con 9 decimales
      // (≈ 0,1 mm): Terra Draw rechaza coordenadas con más precisión, y las importadas o calculadas suelen traer 15
      const r9 = (x: number) => Math.round(x * 1e9) / 1e9;
      const anillo = g.coordinates[0].map((c) => [r9(c[0]), r9(c[1])]).filter((c, i, a) => i === 0 || c[0] !== a[i - 1][0] || c[1] !== a[i - 1][1]);
      const r = td.addFeatures([{ id: fid, type: "Feature", geometry: { type: "Polygon", coordinates: [anillo] }, properties: { mode: "polygon" } }]);
      if (!r[0]?.valid) {
        setAviso({ tono: "error", texto: "Este límite no se puede editar punto a punto (se cruza consigo mismo o tiene puntos repetidos). Usa «Redibujar»." });
        return;
      }
      td.setMode("select");
      td.selectFeature(fid);
      edicionId.current = fid;
      ocultarOriginal(id);
      setEje(null);
      setForma("area");
      setTrazo({ type: "Polygon", coordinates: [anillo] });
      setDibujando(id);
      setEditando(true);
      setAviso(null);
    },
    [ocultarOriginal],
  );

  useEffect(() => {
    const map = mapa.current;
    if (!listo || !map) return;
    (map.getSource("franja") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: eje && trazo ? [{ type: "Feature", geometry: trazo, properties: {} }] : [],
    });
  }, [listo, eje, trazo]);

  const areaTrazoHa = trazo ? turfArea({ type: "Feature", geometry: trazo, properties: {} }) / 10_000 : null;
  /** Área guardada del potrero o área que se está editando (para mostrar cuánto cambia) */
  const areaAntesHa = dibujando && dibujando !== "nuevo" ? (potreros.find((p) => p.id === dibujando)?.areaHa ?? zonas.find((z) => z.id === dibujando)?.areaHa ?? null) : null;

  async function guardarLimite(id: string) {
    if (!trazo) return;
    setGuardandoLimite(id);
    const esZona = zonas.some((z) => z.id === id);
    const geo = esZona && eje ? { type: "LineString", coordinates: eje } : trazo;
    const r = await (esZona ? guardarGeometriaZona : guardarGeometria)(id, JSON.stringify(geo));
    setGuardandoLimite(null);
    if (r?.ok) {
      cancelarDibujo();
      router.refresh();
    } else alert(r?.error ?? "No se pudo guardar");
  }

  // Vista previa de los polígonos importados (numerados para ubicarlos en la lista)
  useEffect(() => {
    const map = mapa.current;
    importando.current = !!lectura;
    if (!listo || !map) return;
    (map.getSource("importados") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: (lectura?.poligonos ?? []).map((p, i) => ({
        type: "Feature",
        geometry: formaFila(p, filas[i]).geometria,
        properties: { i, incluir: filas[i]?.incluir ?? false, color: filas[i]?.zona ? TIPOS_ZONA[filas[i].zona!].color : "#ffd166" },
      })),
    });
  }, [listo, lectura, filas]);

  useEffect(() => {
    const map = mapa.current;
    marcadoresImport.current.forEach((m) => m.remove());
    marcadoresImport.current = [];
    if (!listo || !map || !lectura) return;
    let cancelado = false;
    (async () => {
      const maplibregl = await import("maplibre-gl");
      if (cancelado) return;
      marcadoresImport.current = lectura.poligonos.map((p, i) => {
        const el = document.createElement("div");
        el.className = "pointer-events-none grid size-6 place-items-center rounded-full bg-[#8a5f17] text-[11px] font-bold text-white shadow ring-2 ring-white";
        el.textContent = String(i + 1);
        return new maplibregl.Marker({ element: el }).setLngLat(centroide(p.geometria)).addTo(map);
      });
      map.fitBounds(bboxCoords(lectura.poligonos.flatMap((p) => p.geometria.coordinates[0])), { padding: 60, maxZoom: 17 });
    })();
    return () => {
      cancelado = true;
    };
  }, [listo, lectura]);

  async function abrirArchivo(file: File | undefined) {
    if (!file) return;
    cancelarDibujo();
    setSeleccion(null);
    setZonaSel(null);
    setAviso(null);
    setLeyendo(true);
    try {
      const r = await leerArchivoMapa(file);
      setFilas(filasIniciales(r.poligonos, existentesImport));
      setLectura({ archivo: file.name, ...r });
    } catch (e) {
      setAviso({ tono: "error", texto: e instanceof ErrorMapa ? e.message : "No se pudo leer el archivo. Verifica que no esté dañado." });
    } finally {
      setLeyendo(false);
      if (inputArchivo.current) inputArchivo.current.value = "";
    }
  }

  function cerrarImport() {
    setLectura(null);
    setFilas([]);
  }

  const enfocarImportado = (i: number) => {
    const p = lectura?.poligonos[i];
    if (p && mapa.current) mapa.current.fitBounds(bboxCoords(p.geometria.coordinates[0]), { padding: 80, maxZoom: 18 });
  };

  const irAZona = (z: ZonaMapa) => {
    setZonaSel(z.id);
    setSeleccion(null);
    if (mapa.current) mapa.current.fitBounds(bboxCoords(z.geometria.coordinates[0]), { padding: 80, maxZoom: 18 });
  };

  const irA = (p: PotreroMapa) => {
    setSeleccion(p.id);
    setZonaSel(null);
    if (p.geometria && mapa.current) {
      const c = p.geometria.coordinates[0];
      const xs = c.map((x) => x[0]);
      const ys = c.map((x) => x[1]);
      mapa.current.fitBounds([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], { padding: 80, maxZoom: 18 });
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
      <div className={`relative overflow-hidden rounded-2xl border border-border bg-surface-2 ${alto}`}>
        {/* MapLibre fuerza position:relative en el contenedor, así que se dimensiona con size-full */}
        <div ref={contenedor} className="size-full" role="region" aria-label="Mapa satelital de potreros" />

        {/* Leyenda y modo de color */}
        <div className={`absolute bottom-3 left-3 right-14 flex-col items-start gap-1.5 ${asignando ? "hidden" : "flex"}`}>
          {(
            <div role="radiogroup" aria-label="Colorear potreros por" className="flex rounded-lg bg-surface/90 p-0.5 text-xs font-semibold text-foreground shadow-sm backdrop-blur-sm">
              {(["estado", "prioridad", ...(modulos.length ? (["modulo"] as const) : [])] as ColorPor[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={colorPor === m}
                  onClick={() => setColorPor(m)}
                  data-tip={
                    m === "estado"
                      ? "Colorea por estado: listo, en descanso, en espera por una aplicación u ocupado"
                      : m === "prioridad"
                        ? "Colorea por prioridad de pastoreo según el aforo automático (clima, aforos y pastoreos)"
                        : "Colorea por módulo de pastoreo (hato)"
                  }
                  className={`min-h-8 rounded-md px-3 ${colorPor === m ? "bg-primary text-on-primary" : "hover:bg-surface-2"}`}
                >
                  {m === "estado" ? "Estado" : m === "prioridad" ? "Prioridad" : "Módulo"}
                </button>
              ))}
            </div>
          )}
          <div className="pointer-events-none flex flex-wrap gap-1.5" data-testid="leyenda">
            {colorPor === "prioridad"
              ? ORDEN_PRIORIDAD.filter((k) => potreros.some((p) => p.prioridad === k)).map((k) => (
                  <span key={k} className="chip bg-surface/90 text-foreground shadow-sm backdrop-blur-sm" title={PRIORIDADES[k].descripcion}>
                    <span className="size-2 rounded-full" style={{ background: PRIORIDADES[k].color }} aria-hidden />
                    {PRIORIDADES[k].label}
                  </span>
                ))
              : colorPor === "estado"
              ? (Object.keys(ESTADOS) as EstadoPotrero[]).map((k) => (
                  <span key={k} className="chip bg-surface/90 text-foreground shadow-sm backdrop-blur-sm">
                    <span className="size-2 rounded-full" style={{ background: ESTADOS[k].color }} aria-hidden />
                    {ESTADOS[k].label}
                  </span>
                ))
              : [...modulos, ...(potreros.some((p) => !p.modulo) ? [{ id: "sin", nombre: "Sin módulo", color: SIN_MODULO }] : [])].map((m) => (
                  <span key={m.id} className="chip bg-surface/90 text-foreground shadow-sm backdrop-blur-sm">
                    <span className="size-2 rounded-sm ring-1 ring-black/15" style={{ background: m.color }} aria-hidden />
                    {m.nombre}
                  </span>
                ))}
            {tiposPresentes.map((t) => (
              <span key={t} className="chip bg-surface/90 text-foreground shadow-sm backdrop-blur-sm">
                <span className="size-2 rounded-sm ring-1 ring-black/10" style={{ background: TIPOS_ZONA[t].color }} aria-hidden />
                {TIPOS_ZONA[t].label.split(" (")[0]}
              </span>
            ))}
          </div>
        </div>

        {/* Barra de dibujo y selección */}
        {(editable || !asignando) && (
          <div className={`absolute left-3 top-3 flex flex-wrap gap-2 ${asignando ? "right-14" : "right-14"}`}>
            {asignando ? (
              <div className="w-full rounded-xl bg-surface/95 p-2 shadow-lg backdrop-blur" data-testid="pincel">
                <div className="flex items-center gap-2 pb-2 pl-1 text-xs">
                  <Paintbrush className="size-4 shrink-0 text-primary" aria-hidden />
                  <span className="font-semibold">
                    Elige un módulo y toca los potreros<span className="hidden sm:inline"> en el mapa</span>
                  </span>
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    <button type="button" className="btn-ghost min-h-9 px-2" onClick={deshacer} disabled={historial.length === 0} aria-label="Deshacer" title="Deshacer (Ctrl+Z)">
                      <Undo2 className="size-4" aria-hidden />
                    </button>
                    <button type="button" className="btn min-h-9 px-3" onClick={guardarModulos} disabled={nPendientes === 0 || guardandoMods}>
                      <Check className="size-4" aria-hidden />
                      {guardandoMods ? "Guardando…" : nPendientes ? `Guardar (${nPendientes})` : "Guardar"}
                    </button>
                    <button type="button" className="btn-ghost min-h-9 px-2" onClick={salirAsignar} aria-label="Salir de asignar módulos" title="Salir (Esc)">
                      <X className="size-4" aria-hidden />
                    </button>
                  </span>
                </div>
                <div role="radiogroup" aria-label="Módulo para pintar" className="flex gap-1.5 overflow-x-auto pb-0.5">
                  {[...modulos, null].map((m, i) => {
                    const activo = pincel === (m?.id ?? null);
                    return (
                      <button
                        key={m?.id ?? "sin"}
                        type="button"
                        role="radio"
                        aria-checked={activo}
                        onClick={() => setPincel(m?.id ?? null)}
                        title={m ? (i < 9 ? `Tecla ${i + 1}` : undefined) : "Tecla 0"}
                        className={`flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold transition ${
                          activo ? "bg-foreground text-surface shadow" : "bg-surface-2 text-foreground hover:bg-border"
                        }`}
                      >
                        <span className="size-3 rounded-sm ring-1 ring-black/20" style={{ background: m?.color ?? SIN_MODULO }} aria-hidden />
                        {m?.nombre ?? "Sin módulo"}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : lectura ? null : !dibujando ? (
              <>
                {editable && (
                  <button
                    type="button"
                    className="btn shadow-lg"
                    onClick={() => {
                      salirMulti();
                      empezarDibujo("nuevo");
                    }}
                    disabled={!listo || fincas.length === 0}
                    data-tip="Traza un potrero nuevo, un bosque o un camino tocando sus esquinas en el mapa"
                  >
                    <PenLine className="size-4" aria-hidden />
                    Dibujar
                  </button>
                )}
                {conGeo.length > 0 && (
                  <button
                    type="button"
                    className={`shadow-lg ${multiActivo ? "btn" : "btn-secondary"}`}
                    onClick={() => (multiActivo ? salirMulti() : (setModoMulti(true), setSeleccion(null), setZonaSel(null)))}
                    aria-pressed={multiActivo}
                    disabled={!listo}
                    data-tip={
                      multiActivo
                        ? "Terminar la selección múltiple (Esc)"
                        : "Toca varios potreros para cambiarles el pasto, el módulo o los días a la vez, o para compararlos. Atajos: Shift o Ctrl + clic, y Shift + arrastrar para seleccionar con un rectángulo"
                    }
                  >
                    <SquareDashedMousePointer className="size-4" aria-hidden />
                    {multiActivo ? `Seleccionados: ${seleccionados.length}` : "Seleccionar varios"}
                  </button>
                )}
                {editable && puedeAsignar && conGeo.length > 0 && !multiActivo && (
                  <button
                    type="button"
                    className="btn-secondary shadow-lg"
                    onClick={entrarAsignar}
                    disabled={!listo}
                    data-tip="Elige un módulo y pinta los potreros tocándolos en el mapa"
                  >
                    <Paintbrush className="size-4" aria-hidden />
                    Asignar módulos
                  </button>
                )}
                {editable && !multiActivo && (
                  <button
                    type="button"
                    className="btn-secondary shadow-lg"
                    onClick={() => inputArchivo.current?.click()}
                    disabled={!listo || fincas.length === 0 || leyendo}
                    data-tip="KML, KMZ, GeoJSON, Shapefile (.zip) o GPX. Si ya tienes potreros, el archivo se acomoda encima: actualiza límites, detecta divisiones y uniones y conserva el historial"
                  >
                    <FileUp className="size-4" aria-hidden />
                    {leyendo ? "Leyendo…" : "Importar archivo"}
                  </button>
                )}
                <input
                  ref={inputArchivo}
                  type="file"
                  accept={FORMATOS_MAPA}
                  className="sr-only"
                  tabIndex={-1}
                  aria-label="Archivo de mapa"
                  data-testid="archivo-mapa"
                  onChange={(e) => abrirArchivo(e.target.files?.[0])}
                />
              </>
            ) : editando ? (
              <div className="flex w-full flex-wrap items-center gap-2 rounded-xl bg-surface/95 p-2 pl-3 text-sm shadow-lg backdrop-blur" data-testid="barra-edicion">
                <VectorSquare className="size-4 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0 flex-1 text-xs">
                  <b className="block text-sm">Editando el límite</b>
                  Arrastra los puntos blancos; toca un punto amarillo para agregar uno; clic derecho sobre un punto lo quita.
                </span>
                <span className="num text-sm" aria-live="polite" data-tip="El área se recalcula mientras mueves los puntos">
                  {formatArea(areaTrazoHa, unidad)}
                  {areaAntesHa != null && Math.abs((areaTrazoHa ?? 0) - areaAntesHa) > 1e-6 && (
                    <span className={`block text-xs ${(areaTrazoHa ?? 0) > areaAntesHa ? "text-primary" : "text-warning"}`}>
                      {(areaTrazoHa ?? 0) > areaAntesHa ? "+" : "−"}
                      {formatArea(Math.abs((areaTrazoHa ?? 0) - areaAntesHa), unidad)}
                    </span>
                  )}
                </span>
                <button type="button" className="btn min-h-9 px-3" onClick={() => dibujando && guardarLimite(dibujando)} disabled={!trazo || guardandoLimite != null} data-tip="Guardar el límite nuevo; el área, lo no pastoreable y la altitud se recalculan solos">
                  <Check className="size-4" aria-hidden /> {guardandoLimite ? "Guardando…" : "Guardar"}
                </button>
                <button type="button" className="btn-ghost min-h-9 px-2" onClick={cancelarDibujo} aria-label="Cancelar la edición" title="Cancelar sin guardar">
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-xl bg-surface/95 p-1.5 pl-3 text-sm shadow-lg backdrop-blur">
                {!trazo && dibujando === "nuevo" && (
                  <div role="radiogroup" aria-label="Forma" className="flex gap-0.5 rounded-lg bg-surface-2 p-0.5 text-xs font-semibold">
                    {(
                      [
                        ["area", "Área"],
                        ["linea", "Línea"],
                      ] as const
                    ).map(([v, label]) => (
                      <button
                        key={v}
                        type="button"
                        role="radio"
                        aria-checked={forma === v}
                        onClick={() => empezarDibujo("nuevo", v)}
                        title={v === "linea" ? "Caminos, quebradas o cercas: se convierten en una franja con el ancho que indiques" : "Potreros, bosques, instalaciones"}
                        className={`min-h-8 rounded-md px-2.5 ${forma === v ? "bg-surface text-foreground shadow-sm" : "text-muted hover:text-foreground"}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                <span className="font-medium">
                  {trazo ? (
                    areaTrazoHa! > 5000 ? (
                      <span className="text-danger">Área demasiado grande: acerca el mapa a tu finca y vuelve a dibujar</span>
                    ) : (
                      <>{eje ? "Franja" : "Área"}: <b className="num">{formatArea(areaTrazoHa!, unidad)}</b></>
                    )
                  ) : forma === "linea" ? (
                    "Toca el mapa para marcar el recorrido; toca el último punto otra vez para terminar"
                  ) : (
                    "Toca el mapa para marcar las esquinas; toca el primer punto para cerrar"
                  )}
                </span>
                {trazo && (
                  <button type="button" className="btn-ghost" onClick={() => empezarDibujo(dibujando, forma, anchoRef.current)} aria-label="Volver a dibujar" title="Borrar el trazo y empezar de nuevo">
                    <Undo2 className="size-4" aria-hidden />
                  </button>
                )}
                <button type="button" className="btn-ghost" onClick={cancelarDibujo} aria-label="Cancelar dibujo" title="Cancelar sin guardar">
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Panel lateral */}
      <aside className="space-y-4">
        {aviso && (
          <p
            role={aviso.tono === "error" ? "alert" : "status"}
            className={`flex items-start gap-2 rounded-xl px-4 py-3 text-sm font-medium ${aviso.tono === "error" ? "bg-danger-soft text-danger" : "bg-primary-soft text-primary-strong"}`}
          >
            {aviso.tono === "ok" && <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />}
            <span className="flex-1">{aviso.texto}</span>
            <button type="button" onClick={() => setAviso(null)} aria-label="Cerrar aviso">
              <X className="size-4" aria-hidden />
            </button>
          </p>
        )}
        {asignando ? (
          <div className="card card-pad" data-testid="panel-asignar">
            <div className="mb-2 flex items-start justify-between gap-2">
              <h2 className="flex items-center gap-2 text-lg font-bold">
                <Paintbrush className="size-4 text-primary" aria-hidden /> Asignar módulos
              </h2>
              <button type="button" className="btn-ghost -mr-2 -mt-1" onClick={salirAsignar} aria-label="Salir de asignar módulos">
                <X className="size-4" aria-hidden />
              </button>
            </div>
            <p className="text-sm text-muted">
              Elige un módulo y toca los potreros en el mapa o en la lista. Si tocas otra vez con el mismo módulo, el potrero vuelve a como estaba.
            </p>
            <ul role="radiogroup" aria-label="Módulo para pintar" className="mt-3 space-y-1">
              {[...modulos, null].map((m, i) => {
                const ps = potreros.filter((p) => (moduloDe(p)?.id ?? null) === (m?.id ?? null));
                if (!m && ps.length === 0) return null;
                const activo = pincel === (m?.id ?? null);
                return (
                  <li key={m?.id ?? "sin"}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={activo}
                      onClick={() => setPincel(m?.id ?? null)}
                      className={`flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm transition ${activo ? "bg-surface-2 ring-2 ring-foreground" : "hover:bg-surface-2"}`}
                    >
                      <span className="size-4 shrink-0 rounded ring-1 ring-black/15" style={{ background: m?.color ?? SIN_MODULO }} aria-hidden />
                      <span className="min-w-0 flex-1 truncate font-medium">{m?.nombre ?? "Sin módulo"}</span>
                      <span className="num shrink-0 text-xs text-muted">
                        {plural(ps.length, "potrero")} · {formatArea(ps.reduce((s, p) => s + (p.areaUtilHa ?? 0), 0), unidad, 1)}
                      </span>
                      {(m ? i < 9 : true) && (
                        <kbd className="hidden shrink-0 rounded border border-border px-1 text-[10px] text-muted lg:inline">{m ? i + 1 : 0}</kbd>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <span className="flex-1 text-sm">
                {nPendientes ? <><b className="num">{nPendientes}</b> sin guardar</> : <span className="text-muted">Sin cambios pendientes</span>}
              </span>
              <button type="button" className="btn-ghost" onClick={deshacer} disabled={historial.length === 0}>
                <Undo2 className="size-4" aria-hidden /> Deshacer
              </button>
              <button type="button" className="btn" onClick={guardarModulos} disabled={nPendientes === 0 || guardandoMods}>
                <Check className="size-4" aria-hidden /> {guardandoMods ? "Guardando…" : "Guardar"}
              </button>
            </div>
            <p className="mt-2 hidden text-xs text-muted lg:block">Atajos: 1–9 elige módulo, 0 sin módulo, Ctrl+Z deshace, Esc sale.</p>
          </div>
        ) : lectura ? (
          <PanelImportar
            archivo={lectura.archivo}
            poligonos={lectura.poligonos}
            avisos={lectura.avisos}
            filas={filas}
            setFilas={setFilas}
            fincas={fincas}
            modulos={modulos}
            existentes={existentesImport}
            zonasExistentes={zonas.map((z) => ({ id: z.id, nombre: z.nombre, tipo: z.tipo, geometria: z.geometria }))}
            tiposPasto={tiposPasto}
            guardarTipoPasto={guardarTipoPasto}
            unidad={unidad}
            enfocar={enfocarImportado}
            importar={importarPotreros}
            onCancelar={cerrarImport}
            onListo={(m) => {
              cerrarImport();
              setAviso({ tono: "ok", texto: m });
              router.refresh();
            }}
          />
        ) : dibujando === "nuevo" && trazo && eje ? (
          <div className="card card-pad">
            <ActionForm
              action={crearZona}
              onSuccess={() => {
                cancelarDibujo();
                router.refresh();
              }}
            >
              <input type="hidden" name="eje" value={JSON.stringify(eje)} />
              <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm">
                Línea de <b className="num">{formatNum(longitudM(eje), 0)} m</b> → franja de <b className="num">{formatArea(areaTrazoHa, unidad)}</b>. Se descuenta sola de los potreros que cruce.
              </p>
              <Field label="Tipo" name="tipo" required>
                <select
                  className="input"
                  value={tipoLinea}
                  onChange={(e) => {
                    const t = e.target.value as TipoZona;
                    // Propone el ancho típico del tipo, salvo que el usuario ya lo haya cambiado
                    if (ancho === String(ANCHO_DEFECTO[tipoLinea])) fijarAncho(String(ANCHO_DEFECTO[t]), eje);
                    setTipoLinea(t);
                  }}
                >
                  {TIPOS_ZONA_IDS.map((t) => <option key={t} value={t}>{TIPOS_ZONA[t].label}</option>)}
                </select>
              </Field>
              <Field label="Ancho (m)" name="anchoM" required hint="Ancho total de la franja: camino ~4 m; protección de quebrada 15 m por lado (30 m)">
                <input
                  className="input num"
                  type="number"
                  inputMode="decimal"
                  min={ANCHO_MIN_M}
                  max={ANCHO_MAX_M}
                  step="0.5"
                  value={ancho}
                  onChange={(e) => fijarAncho(e.target.value, eje)}
                />
              </Field>
              <Field label="Nombre" name="nombre" hint="Opcional, p. ej. Camino a la lechería">
                <input className="input" maxLength={120} />
              </Field>
              <Field label="Finca" name="fincaId" required>
                <select className="input">
                  {fincas.map((f) => <option key={f.id} value={f.id}>{f.nombre}</option>)}
                </select>
              </Field>
              <Submit className="btn w-full">Guardar área no pastoreable</Submit>
            </ActionForm>
          </div>
        ) : dibujando === "nuevo" && trazo && tipoTrazo === "zona" ? (
          <div className="card card-pad">
            <SelectorTrazo valor={tipoTrazo} cambiar={setTipoTrazo} />
            <ActionForm
              action={crearZona}
              onSuccess={() => {
                cancelarDibujo();
                router.refresh();
              }}
            >
              <input type="hidden" name="geometria" value={JSON.stringify(trazo)} />
              <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm">
                Área: <b className="num">{formatArea(areaTrazoHa, unidad)}</b>. Se descuenta sola de los potreros que toque.
              </p>
              <Field label="Tipo" name="tipo" required>
                <select className="input" defaultValue="bosque">
                  {TIPOS_ZONA_IDS.map((t) => <option key={t} value={t}>{TIPOS_ZONA[t].label}</option>)}
                </select>
              </Field>
              <Field label="Nombre" name="nombre" hint="Opcional, p. ej. Bosque de la quebrada">
                <input className="input" maxLength={120} />
              </Field>
              <Field label="Finca" name="fincaId" required>
                <select className="input">
                  {fincas.map((f) => <option key={f.id} value={f.id}>{f.nombre}</option>)}
                </select>
              </Field>
              <Submit className="btn w-full">Guardar área no pastoreable</Submit>
            </ActionForm>
          </div>
        ) : dibujando === "nuevo" && trazo ? (
          <div className="card card-pad">
            <SelectorTrazo valor={tipoTrazo} cambiar={setTipoTrazo} />
            <ActionForm
              action={crearPotrero}
              onSuccess={() => {
                cancelarDibujo();
                router.refresh();
              }}
            >
              <input type="hidden" name="geometria" value={JSON.stringify(trazo)} />
              <p className="rounded-lg bg-primary-soft px-3 py-2 text-sm text-primary-strong">
                Área calculada: <b className="num">{formatArea(areaTrazoHa, unidad)}</b>
              </p>
              <Field label="Nombre" name="nombre" required>
                <input className="input" placeholder="Ej. Potrero 7" autoFocus />
              </Field>
              <Field label="Finca" name="fincaId" required>
                <select className="input">
                    {fincas.map((f) => <option key={f.id} value={f.id}>{f.nombre}</option>)}
                  </select>
              </Field>
              {modulos.length > 0 && (
                <Field label="Módulo" name="moduloId">
                  <select className="input">
                    <option value="">Sin módulo</option>
                    {modulos.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}
                  </select>
                </Field>
              )}
              <Field label="Tipo de pasto" name="tipoPasto">
                <SelectorPasto opciones={tiposPasto} guardar={guardarTipoPasto} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Días de descanso" name="diasDescanso" hint="Objetivo">
                  <input className="input" type="number" inputMode="numeric" min={1} defaultValue={30} />
                </Field>
                <Field label="Días de ocupación" name="diasOcupacion" hint="Objetivo">
                  <input className="input" type="number" inputMode="numeric" min={1} defaultValue={1} />
                </Field>
              </div>
              <Submit className="btn w-full">Guardar potrero</Submit>
            </ActionForm>
          </div>
        ) : multiActivo ? (
          <div className="card card-pad" data-testid="panel-seleccion">
            <div className="mb-2 flex items-start justify-between gap-2">
              <h2 className="flex items-center gap-2 text-lg font-bold">
                <SquareDashedMousePointer className="size-4 text-primary" aria-hidden />
                {seleccionados.length ? plural(seleccionados.length, "potrero seleccionado", "potreros seleccionados") : "Selecciona potreros"}
              </h2>
              <button type="button" className="btn-ghost -mr-2 -mt-1" onClick={salirMulti} aria-label="Terminar la selección" title="Terminar la selección (Esc)">
                <X className="size-4" aria-hidden />
              </button>
            </div>
            {seleccionados.length === 0 ? (
              <p className="text-sm text-muted">
                Toca los potreros en el mapa o en la lista. En computadora: <b>Shift + arrastrar</b> marca todos los que toque el rectángulo.
              </p>
            ) : (
              <p className="num text-sm text-muted">
                {formatArea(potreros.filter((p) => seleccionados.includes(p.id)).reduce((s, p) => s + (p.areaUtilHa ?? 0), 0), unidad, 1)} aprovechables
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button type="button" className="chip min-h-8 bg-surface-2 px-3 text-foreground hover:bg-border" onClick={() => sumarIds(conGeo.map((p) => p.id))} data-tip="Seleccionar todos los potreros dibujados">
                Todos
              </button>
              {modulos.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="chip min-h-8 bg-surface-2 px-3 text-foreground hover:bg-border"
                  onClick={() => sumarIds(potreros.filter((p) => p.modulo?.id === m.id).map((p) => p.id))}
                  data-tip={`Agregar todos los potreros de ${m.nombre}`}
                >
                  <span className="size-2 rounded-sm ring-1 ring-black/15" style={{ background: m.color }} aria-hidden />
                  {m.nombre}
                </button>
              ))}
              {seleccionados.length > 0 && (
                <button type="button" className="chip min-h-8 px-3 text-muted hover:bg-surface-2" onClick={() => setSeleccionados([])} data-tip="Quitar todos de la selección">
                  Ninguno
                </button>
              )}
            </div>
            {seleccionados.length > 0 && (
              <>
                {editable && editarPotreros && (
                  <div className="mt-4 space-y-3 border-t border-border pt-3" aria-label="Cambiar a los seleccionados">
                    <p className="text-sm font-semibold">Cambiar a los {seleccionados.length} seleccionados</p>
                    <label className="block">
                      <span className="label">Tipo de pasto</span>
                      <SelectorPasto
                        opciones={tiposPasto}
                        guardar={guardarTipoPasto}
                        value={masPasto}
                        onChange={setMasPasto}
                        extra={{ value: "__igual", label: "No cambiar" }}
                        aria-label="Tipo de pasto para los seleccionados"
                      />
                    </label>
                    {modulos.length > 0 && (
                      <label className="block">
                        <span className="label">Módulo</span>
                        <select className="input" value={masModulo} onChange={(e) => setMasModulo(e.target.value)}>
                          <option value="__igual">No cambiar</option>
                          <option value="">Sin módulo</option>
                          {modulos.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}
                        </select>
                      </label>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                      <label className="block">
                        <span className="label" data-tip="Días que debe descansar cada potrero entre pastoreos. Vacío = no cambiar">Días descanso</span>
                        <input className="input num" type="number" inputMode="numeric" min={1} max={365} placeholder="No cambiar" value={masDescanso} onChange={(e) => setMasDescanso(e.target.value)} />
                      </label>
                      <label className="block">
                        <span className="label" data-tip="Días que el lote se queda en cada potrero. Vacío = no cambiar">Días ocupación</span>
                        <input className="input num" type="number" inputMode="numeric" min={1} max={60} placeholder="No cambiar" value={masOcupacion} onChange={(e) => setMasOcupacion(e.target.value)} />
                      </label>
                    </div>
                    <button type="button" className="btn w-full" onClick={guardarMasivo} disabled={guardandoMas}>
                      <Check className="size-4" aria-hidden /> {guardandoMas ? "Guardando…" : `Aplicar a ${plural(seleccionados.length, "potrero")}`}
                    </button>
                  </div>
                )}
                <Link
                  href={`/app/${slug}/comparar?ids=${seleccionados.slice(0, 8).join(",")}`}
                  className="btn-secondary mt-3 w-full"
                  data-tip="Compara cobertura, crecimiento, descanso, carga y costos de los seleccionados (hasta 8)"
                >
                  <GitCompareArrows className="size-4" aria-hidden /> Comparar{seleccionados.length > 8 ? " los primeros 8" : ""}
                </Link>
              </>
            )}
          </div>
        ) : sel ? (
          <div className="card card-pad">
            <div className="mb-3 flex items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold">{sel.nombre}</h2>
                <p className="text-xs text-muted">{sel.fincaNombre}</p>
                {modulos.length > 0 && <ModuloChip modulo={sel.modulo} className="mt-1.5" />}
              </div>
              <button type="button" className="btn-ghost -mr-2 -mt-1" onClick={() => setSeleccion(null)} aria-label="Cerrar detalle">
                <X className="size-4" aria-hidden />
              </button>
            </div>
            <span className="chip mb-3" style={{ background: `${ESTADOS[sel.estado].color}22`, color: "var(--foreground)" }}>
              <span className="size-1.5 rounded-full" style={{ background: ESTADOS[sel.estado].color }} aria-hidden />
              {ESTADOS[sel.estado].label}
            </span>
            <p className="text-sm">{sel.detalle}</p>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
              <div><dt className="text-xs text-muted">Área aprovechable</dt><dd className="num font-semibold">{formatArea(sel.areaUtilHa, unidad)}</dd></div>
              <div><dt className="text-xs text-muted">Pasto</dt><dd className="font-semibold">{sel.tipoPasto ?? "—"}</dd></div>
              <div><dt className="text-xs text-muted">Cobertura estimada</dt><dd className="num font-semibold">{sel.cobertura == null ? "—" : `${formatNum(sel.cobertura, 0)} kg MS/ha`}</dd></div>
              <div>
                <dt className="text-xs text-muted">Prioridad</dt>
                <dd className="flex items-center gap-1.5 font-semibold">
                  <span className="size-2 rounded-full" style={{ background: PRIORIDADES[sel.prioridad].color }} aria-hidden />
                  {PRIORIDADES[sel.prioridad].label}
                </dd>
              </div>
              {sel.areaHa != null && sel.areaUtilHa != null && sel.areaHa - sel.areaUtilHa > 0.005 && (
                <div className="col-span-2">
                  <dt className="text-xs text-muted">No pastoreable dentro del potrero</dt>
                  <dd className="num font-semibold">{formatArea(sel.areaHa - sel.areaUtilHa, unidad)} de {formatArea(sel.areaHa, unidad)}</dd>
                </div>
              )}
              <div>
                <dt className="flex items-center gap-1 text-xs text-muted" data-tip="Calculada sola con el modelo de elevación en la zona del potrero cada vez que se dibuja o se edita su límite">
                  <Mountain className="size-3" aria-hidden /> Altitud
                </dt>
                <dd className="num font-semibold">{sel.altitudMsnm == null ? "—" : `${formatNum(sel.altitudMsnm, 0)} msnm`}</dd>
              </div>
              <div>
                <dt className="flex items-center gap-1 text-xs text-muted" data-tip="Cuándo estará en su punto y cuándo se pasa si no se pastorea, con el pronóstico del clima">
                  <CalendarCheck className="size-3" aria-hidden /> Predicción
                </dt>
                <dd className="text-xs font-semibold">{textoPrediccion(sel, hoy)}</dd>
              </div>
            </dl>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link href={`/app/${slug}/potreros/${sel.id}`} className="btn flex-1" data-tip="Pastoreos, aforos, aplicaciones, labores y predicción de este potrero">
                Ver historial <ArrowRight className="size-4" aria-hidden />
              </Link>
              {editable && dibujando !== sel.id && sel.geometria && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => empezarEdicion(sel.id, sel.geometria!)}
                  data-tip="Mueve las esquinas del límite en el mapa; el área se recalcula al instante"
                >
                  <VectorSquare className="size-4" aria-hidden /> Editar límite
                </button>
              )}
              {editable && dibujando !== sel.id && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => empezarDibujo(sel.id)}
                  data-tip={sel.geometria ? "Borra el límite y trázalo de nuevo desde cero" : "Traza el límite de este potrero en el mapa"}
                >
                  <PenLine className="size-4" aria-hidden /> {sel.geometria ? "Redibujar" : "Dibujar"}
                </button>
              )}
            </div>
            {dibujando === sel.id && trazo && !editando && (
              <button type="button" className="btn mt-2 w-full" onClick={() => guardarLimite(sel.id)} disabled={guardandoLimite === sel.id}>
                <Check className="size-4" aria-hidden /> Guardar límite ({formatArea(areaTrazoHa, unidad)})
              </button>
            )}
          </div>
        ) : zSel ? (
          <div className="card card-pad" data-testid="detalle-zona">
            <div className="mb-3 flex items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold">{zSel.nombre}</h2>
                <p className="text-xs text-muted">{zSel.fincaNombre} · área no pastoreable</p>
              </div>
              <button type="button" className="btn-ghost -mr-2 -mt-1" onClick={() => setZonaSel(null)} aria-label="Cerrar detalle">
                <X className="size-4" aria-hidden />
              </button>
            </div>
            <span className="chip mb-3" style={{ background: `${TIPOS_ZONA[zSel.tipo].color}26`, color: "var(--foreground)" }}>
              <span className="size-2 rounded-sm" style={{ background: TIPOS_ZONA[zSel.tipo].color }} aria-hidden />
              {TIPOS_ZONA[zSel.tipo].label}
            </span>
            <p className="text-sm">
              <span className="text-muted">Área:</span> <b className="num">{formatArea(zSel.areaHa, unidad)}</b>
              {zSel.anchoM != null && (
                <span className="block text-xs text-muted">
                  Franja de <span className="num">{formatNum(zSel.anchoM, 1)}</span> m de ancho
                  {zSel.largoM != null && <> sobre <span className="num">{formatNum(zSel.largoM, 0)}</span> m de línea</>}
                </span>
              )}
            </p>
            {editable && (
              <>
                <ActionForm
                  key={zSel.id}
                  action={actualizarZona.bind(null, zSel.id)}
                  className="mt-3 space-y-3 border-t border-border pt-3"
                  version={`${zSel.nombre}|${zSel.tipo}|${zSel.anchoM}`}
                >
                  <Field label="Nombre" name="nombre" required>
                    <input className="input" defaultValue={zSel.nombre} maxLength={120} />
                  </Field>
                  <Field label="Tipo" name="tipo" required>
                    <select className="input" defaultValue={zSel.tipo}>
                      {TIPOS_ZONA_IDS.map((t) => <option key={t} value={t}>{TIPOS_ZONA[t].label}</option>)}
                    </select>
                  </Field>
                  {zSel.anchoM != null && (
                    <Field label="Ancho (m)" name="anchoM" required>
                      <input className="input num" type="number" inputMode="decimal" min={ANCHO_MIN_M} max={ANCHO_MAX_M} step="0.5" defaultValue={zSel.anchoM} />
                    </Field>
                  )}
                  <Submit className="btn w-full">Guardar</Submit>
                </ActionForm>
                <div className="mt-2 flex flex-wrap gap-2">
                  {dibujando !== zSel.id && zSel.anchoM == null && (
                    <button
                      type="button"
                      className="btn-secondary flex-1"
                      onClick={() => empezarEdicion(zSel.id, zSel.geometria)}
                      data-tip="Mueve las esquinas del área en el mapa; lo que se descuenta de cada potrero se recalcula"
                    >
                      <VectorSquare className="size-4" aria-hidden /> Editar límite
                    </button>
                  )}
                  {dibujando !== zSel.id && (
                    <button
                      type="button"
                      className="btn-secondary flex-1"
                      onClick={() => (zSel.anchoM != null ? empezarDibujo(zSel.id, "linea", zSel.anchoM) : empezarDibujo(zSel.id))}
                      data-tip="Borra el trazo y dibújalo de nuevo"
                    >
                      <PenLine className="size-4" aria-hidden /> Redibujar
                    </button>
                  )}
                  <BotonAccion
                    key={`del-${zSel.id}`}
                    action={eliminarZona.bind(null, zSel.id)}
                    className="btn-ghost text-danger"
                    confirmar={`¿Eliminar «${zSel.nombre}»? Su área vuelve a contarse como pastoreable.`}
                  >
                    <Trash2 className="size-4" aria-hidden /> Eliminar
                  </BotonAccion>
                </div>
                {dibujando === zSel.id && trazo && !editando && (
                  <button type="button" className="btn mt-2 w-full" onClick={() => guardarLimite(zSel.id)} disabled={guardandoLimite === zSel.id}>
                    <Check className="size-4" aria-hidden /> Guardar límite ({formatArea(areaTrazoHa, unidad)})
                  </button>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="card card-pad text-sm text-muted">
            <p className="flex items-center gap-2 font-semibold text-foreground"><Layers className="size-4 text-primary" aria-hidden /> {plural(potreros.length, "potrero")}</p>
            <p className="mt-1">
              {editable
                ? fincas.length === 0
                  ? "Crea una finca en Ajustes para empezar a dibujar."
                  : conGeo.length === 0
                    ? "¿Ya tienes el mapa de la finca? Usa «Importar archivo» (KML/KMZ de Google Earth, Shapefile, GeoJSON o GPX). Si no, acércate a tu finca y toca «Dibujar»."
                    : "Toca un potrero para ver su estado. Con «Dibujar» agregas potreros o marcas bosque, caminos y quebradas, que no cuentan como área de pastoreo."
                : "Toca un potrero para ver su estado."}
            </p>
          </div>
        )}

        <div className="card overflow-hidden">
          <h2 className="border-b border-border px-4 py-3 text-sm font-bold">Potreros</h2>
          <ul className="max-h-[42dvh] divide-y divide-border overflow-y-auto">
            {potreros.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => (asignando ? pintar(p.id) : multiActivo ? alternar(p.id) : irA(p))}
                  aria-pressed={asignando ? undefined : multiActivo ? seleccionados.includes(p.id) : seleccion === p.id}
                  title={asignando ? `Pintar con ${pincel ? modPorId.get(pincel)?.nombre : "Sin módulo"}` : multiActivo ? (seleccionados.includes(p.id) ? "Quitar de la selección" : "Agregar a la selección") : undefined}
                  className={`flex min-h-12 w-full items-center gap-3 px-4 text-left text-sm hover:bg-surface-2 ${(!asignando && seleccion === p.id) || (multiActivo && seleccionados.includes(p.id)) ? "bg-surface-2" : ""}`}
                >
                  {multiActivo && (
                    <span className={`grid size-4 shrink-0 place-items-center rounded border ${seleccionados.includes(p.id) ? "border-primary bg-primary text-on-primary" : "border-border"}`} aria-hidden>
                      {seleccionados.includes(p.id) && <Check className="size-3" />}
                    </span>
                  )}
                  <span
                    className={`size-2.5 shrink-0 rounded-full ${asignando && p.id in pendientes ? "ring-2 ring-foreground ring-offset-1 ring-offset-surface" : ""}`}
                    style={{ background: colorEf(p, colorPor) }}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">{p.nombre}</span>
                  <span className="truncate text-xs text-muted">
                    {asignando ? moduloDe(p)?.nombre ?? "Sin módulo" : p.geometria ? formatArea(p.areaUtilHa, unidad, 1) : "sin dibujar"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {sinGeo.length > 0 && editable && (
            <p className="border-t border-border px-4 py-2 text-xs text-muted">
              {sinGeo.length} sin límite dibujado: selecciónalo y usa «Dibujar».
            </p>
          )}
        </div>

        {zonas.length > 0 && (
          <div className="card overflow-hidden">
            <h2 className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-bold">
              <Trees className="size-4 text-primary" aria-hidden /> Áreas no pastoreables
              <span className="num ml-auto text-xs font-medium text-muted">{formatArea(zonas.reduce((s, z) => s + z.areaHa, 0), unidad, 1)}</span>
            </h2>
            <ul className="max-h-[30dvh] divide-y divide-border overflow-y-auto" aria-label="Áreas no pastoreables">
              {zonas.map((z) => (
                <li key={z.id}>
                  <button
                    type="button"
                    onClick={() => irAZona(z)}
                    aria-pressed={zonaSel === z.id}
                    className={`flex min-h-12 w-full items-center gap-3 px-4 text-left text-sm hover:bg-surface-2 ${zonaSel === z.id ? "bg-surface-2" : ""}`}
                  >
                    <span className="size-2.5 shrink-0 rounded-sm" style={{ background: TIPOS_ZONA[z.tipo].color }} aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium">{z.nombre}</span>
                    <span className="text-xs text-muted">{formatArea(z.areaHa, unidad, 1)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </aside>
    </div>
  );
}

/** Elige si el polígono recién trazado es un potrero o un área no pastoreable. */
function SelectorTrazo({ valor, cambiar }: { valor: "potrero" | "zona"; cambiar: (v: "potrero" | "zona") => void }) {
  return (
    <div role="radiogroup" aria-label="¿Qué dibujaste?" className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1 text-sm font-semibold">
      {(
        [
          ["potrero", "Potrero"],
          ["zona", "No pastoreable"],
        ] as const
      ).map(([v, label]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={valor === v}
          onClick={() => cambiar(v)}
          className={`min-h-10 rounded-lg px-3 ${valor === v ? "bg-surface text-foreground shadow-sm" : "text-muted hover:text-foreground"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
