import "server-only";
import { after } from "next/server";
import { and, eq, gte, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { ZONA_HORARIA, hoyCR, sumarDias } from "@/lib/dominio";

/**
 * Clima diario de cada finca desde Open-Meteo (servicio público, sin llave):
 * lluvia, temperatura máxima y mínima y evapotranspiración de referencia (FAO-56).
 * Alimenta el aforo automático: el modelo de forraje (src/lib/forraje.ts) usa la temperatura real
 * del día, el balance de agua con la lluvia y la ETo medidas, y el pronóstico de 16 días.
 *
 * Solo se envían las coordenadas del centro de la finca; ningún nombre ni dato de la cuenta.
 */

type Punto = [lng: number, lat: number];

/** Días de historia que usa el modelo (igual que el pluviómetro en consultas.ts). */
export const DIAS_HISTORIA_CLIMA = 200;
/** Días de pronóstico (máximo de Open-Meteo). */
const DIAS_PRONOSTICO = 16;
/** Pasadas estas horas se vuelve a descargar (el pronóstico cambia varias veces al día). */
const VIGENCIA_HORAS = 3;
const DIARIO = "precipitation_sum,temperature_2m_max,temperature_2m_min,et0_fao_evapotranspiration";

type Respuesta = {
  elevation?: number;
  daily?: {
    time: string[];
    precipitation_sum: (number | null)[];
    temperature_2m_max: (number | null)[];
    temperature_2m_min: (number | null)[];
    et0_fao_evapotranspiration: (number | null)[];
  };
};

async function pedir(url: string, ms: number): Promise<Respuesta> {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms), cache: "no-store" });
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  return (await res.json()) as Respuesta;
}

const num = (x: number | null | undefined, dec = 1) => (x == null || !Number.isFinite(x) ? null : x.toFixed(dec));

/** Descarga y guarda el clima de una finca. `completo`: también los ~200 días de historia (primera vez). */
async function sincronizarFinca(orgId: string, fincaId: string, [lng, lat]: Punto, completo: boolean) {
  const hoy = hoyCR();
  const base = `latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}&daily=${DIARIO}&timezone=${encodeURIComponent(ZONA_HORARIA)}`;
  const pedidos = [pedir(`https://api.open-meteo.com/v1/forecast?${base}&past_days=${completo ? 92 : 10}&forecast_days=${DIAS_PRONOSTICO}`, 15_000)];
  // El pronóstico trae hasta 92 días atrás; lo anterior sale del archivo histórico (reanálisis ERA5)
  if (completo) pedidos.push(pedir(`https://archive-api.open-meteo.com/v1/archive?${base}&start_date=${sumarDias(hoy, -DIAS_HISTORIA_CLIMA)}&end_date=${sumarDias(hoy, -91)}`, 15_000));
  const respuestas = await Promise.allSettled(pedidos);
  const filas = new Map<string, typeof schema.climaDiario.$inferInsert>();
  // El archivo va primero y el pronóstico encima: en fechas repetidas manda el más reciente
  for (const r of [...respuestas].reverse()) {
    if (r.status !== "fulfilled" || !r.value.daily) continue;
    const { daily: d, elevation } = r.value;
    d.time.forEach((fecha, i) => {
      if (d.precipitation_sum[i] == null && d.temperature_2m_max[i] == null) return;
      filas.set(fecha, {
        orgId,
        fincaId,
        fecha,
        lluviaMm: num(d.precipitation_sum[i]),
        tMax: num(d.temperature_2m_max[i]),
        tMin: num(d.temperature_2m_min[i]),
        etoMm: num(d.et0_fao_evapotranspiration[i]),
        elevacionRef: elevation == null ? null : Math.round(elevation),
        pronostico: fecha > hoy,
        actualizadoEn: new Date(),
      });
    });
  }
  if (respuestas[0].status === "rejected") throw respuestas[0].reason;
  if (!filas.size) return;
  const valores = [...filas.values()];
  for (let i = 0; i < valores.length; i += 200) {
    await db
      .insert(schema.climaDiario)
      .values(valores.slice(i, i + 200))
      .onConflictDoUpdate({
        target: [schema.climaDiario.fincaId, schema.climaDiario.fecha],
        set: {
          lluviaMm: sql`excluded.lluvia_mm`,
          tMax: sql`excluded.t_max`,
          tMin: sql`excluded.t_min`,
          etoMm: sql`excluded.eto_mm`,
          elevacionRef: sql`excluded.elevacion_ref`,
          pronostico: sql`excluded.pronostico`,
          actualizadoEn: sql`excluded.actualizado_en`,
        },
      });
  }
  // Historia que ya no usa el modelo
  await db.delete(schema.climaDiario).where(and(eq(schema.climaDiario.fincaId, fincaId), sql`${schema.climaDiario.fecha} < ${sumarDias(hoy, -DIAS_HISTORIA_CLIMA - 30)}::date`));
}

/**
 * Ubicación de cada finca: su centro guardado o, si no tiene, el promedio de sus potreros dibujados
 * (se guarda como centro para la próxima vez).
 */
export async function ubicacionesFincas(orgId: string): Promise<Map<string, Punto>> {
  const fincas = await db.select({ id: schema.fincas.id, centro: schema.fincas.centro }).from(schema.fincas).where(eq(schema.fincas.orgId, orgId));
  const out = new Map<string, Punto>();
  for (const f of fincas) if (f.centro) out.set(f.id, f.centro);
  const faltan = fincas.filter((f) => !f.centro).map((f) => f.id);
  if (!faltan.length) return out;
  const { rows } = await db.execute<{ finca_id: string; lng: number; lat: number }>(sql`
    select finca_id, avg((geometria->'coordinates'->0->0->>0)::float8) as lng, avg((geometria->'coordinates'->0->0->>1)::float8) as lat
      from potreros
     where org_id = ${orgId} and geometria is not null
     group by finca_id`);
  for (const r of rows) {
    if (!faltan.includes(r.finca_id) || r.lng == null || r.lat == null) continue;
    const c: Punto = [Number(r.lng), Number(r.lat)];
    out.set(r.finca_id, c);
    await db.update(schema.fincas).set({ centro: c }).where(and(eq(schema.fincas.id, r.finca_id), eq(schema.fincas.orgId, orgId)));
  }
  return out;
}

/** Descargas en curso por finca (evita pedir lo mismo dos veces si se abren varias páginas a la vez). */
const enCurso = new Map<string, Promise<void>>();

function sincronizar(orgId: string, fincaId: string, punto: Punto, completo: boolean) {
  const previa = enCurso.get(fincaId);
  if (previa) return previa;
  const p = sincronizarFinca(orgId, fincaId, punto, completo)
    .catch((e) => console.warn(`Clima de la finca ${fincaId}: ${e instanceof Error ? e.message : e}`))
    .finally(() => enCurso.delete(fincaId));
  enCurso.set(fincaId, p);
  return p;
}

/**
 * Deja el clima de las fincas al día. La primera vez descarga en línea (la página espera, máx. ~15 s);
 * después, si está viejo, lo refresca cuando la página ya se envió (no la hace esperar).
 */
export async function asegurarClima(orgId: string) {
  const [ubicaciones, estado] = await Promise.all([
    ubicacionesFincas(orgId),
    db.execute<{ finca_id: string; ultima: string; hoy: boolean }>(sql`
      select finca_id, max(actualizado_en)::text as ultima, bool_or(fecha = ${hoyCR()}::date) as hoy
        from clima_diario where org_id = ${orgId} group by finca_id`),
  ]);
  const porFinca = new Map(estado.rows.map((r) => [r.finca_id, r]));
  const primeras: Promise<void>[] = [];
  for (const [fincaId, punto] of ubicaciones) {
    const e = porFinca.get(fincaId);
    if (!e) {
      primeras.push(sincronizar(orgId, fincaId, punto, true));
      continue;
    }
    const viejo = Date.now() - Date.parse(e.ultima) > VIGENCIA_HORAS * 3_600_000 || !e.hoy;
    if (!viejo) continue;
    try {
      after(() => sincronizar(orgId, fincaId, punto, false));
    } catch {
      // Fuera de una petición (scripts): se descarga en el momento
      primeras.push(sincronizar(orgId, fincaId, punto, false));
    }
  }
  await Promise.all(primeras);
}

export type DiaClima = { lluvia: number | null; tMax: number | null; tMin: number | null; eto: number | null; pronostico: boolean };
export type ClimaFinca = { dias: Map<string, DiaClima>; elevacionRef: number | null; hasta: string | null; actualizado: string | null };

/** Clima guardado de las fincas desde una fecha. */
export async function climaGuardado(orgId: string, desde: string): Promise<Map<string, ClimaFinca>> {
  const filas = await db
    .select({
      fincaId: schema.climaDiario.fincaId,
      fecha: schema.climaDiario.fecha,
      lluvia: schema.climaDiario.lluviaMm,
      tMax: schema.climaDiario.tMax,
      tMin: schema.climaDiario.tMin,
      eto: schema.climaDiario.etoMm,
      elevacionRef: schema.climaDiario.elevacionRef,
      pronostico: schema.climaDiario.pronostico,
      actualizado: schema.climaDiario.actualizadoEn,
    })
    .from(schema.climaDiario)
    .where(and(eq(schema.climaDiario.orgId, orgId), gte(schema.climaDiario.fecha, desde)))
    .orderBy(schema.climaDiario.fecha);
  const out = new Map<string, ClimaFinca>();
  const n = (x: string | null) => (x == null ? null : Number(x));
  for (const f of filas) {
    let c = out.get(f.fincaId);
    if (!c) out.set(f.fincaId, (c = { dias: new Map(), elevacionRef: null, hasta: null, actualizado: null }));
    c.dias.set(f.fecha, { lluvia: n(f.lluvia), tMax: n(f.tMax), tMin: n(f.tMin), eto: n(f.eto), pronostico: f.pronostico });
    if (f.elevacionRef != null) c.elevacionRef = f.elevacionRef;
    c.hasta = f.fecha;
    const a = f.actualizado.toISOString();
    if (!c.actualizado || a > c.actualizado) c.actualizado = a;
  }
  return out;
}

// ───────────── Elevación ─────────────

export class ErrorElevacion extends Error {}

/**
 * Altitud (msnm) de cada punto con el modelo de elevación Copernicus GLO-90 (Open-Meteo), de 100 en 100.
 * Devuelve null en los puntos sin dato; lanza ErrorElevacion si el servicio no responde.
 */
export async function elevaciones(puntos: Punto[]): Promise<(number | null)[]> {
  const out: (number | null)[] = [];
  for (let i = 0; i < puntos.length; i += 100) {
    const lote = puntos.slice(i, i + 100);
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lote.map((c) => c[1].toFixed(5)).join(",")}&longitude=${lote.map((c) => c[0].toFixed(5)).join(",")}`;
    let elev: number[];
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      elev = ((await res.json()) as { elevation: number[] }).elevation;
    } catch {
      throw new ErrorElevacion(out.length ? `parcial:${out.length}` : "sin respuesta");
    }
    for (const m of lote.map((_, k) => elev[k])) out.push(typeof m === "number" && Number.isFinite(m) && m >= 0 && m <= 4000 ? m : null);
  }
  return out;
}

type Pol = { type: "Polygon"; coordinates: number[][][] };

/**
 * Puntos para medir la altitud de un potrero: el centro y hasta 4 vértices repartidos por el borde,
 * metidos un 30 % hacia el centro. En ladera el promedio representa mejor el potrero que solo el centro.
 */
export function puntosMuestra(g: Pol): Punto[] {
  const anillo = g.coordinates[0].slice(0, -1);
  const c: Punto = [anillo.reduce((s, x) => s + x[0], 0) / anillo.length, anillo.reduce((s, x) => s + x[1], 0) / anillo.length];
  const paso = Math.max(1, Math.floor(anillo.length / 4));
  const borde = anillo.filter((_, i) => i % paso === 0).slice(0, 4).map((v): Punto => [c[0] + (v[0] - c[0]) * 0.7, c[1] + (v[1] - c[1]) * 0.7]);
  return [c, ...borde];
}

/**
 * Calcula y guarda la altitud de los potreros indicados (promedio de sus puntos de muestra)
 * y, si la finca no tiene altitud propia, le pone el promedio de sus potreros ponderado por área.
 * Devuelve cuántos potreros quedaron con altitud. No lanza: si el servicio falla, deja todo como estaba.
 */
export async function altitudDePotreros(orgId: string, potreros: { id: string; geometria: Pol | null }[]): Promise<number> {
  const conGeo = potreros.filter((p): p is { id: string; geometria: Pol } => !!p.geometria);
  if (!conGeo.length) return 0;
  const muestras = conGeo.map((p) => puntosMuestra(p.geometria));
  let elev: (number | null)[];
  try {
    elev = await elevaciones(muestras.flat());
  } catch {
    return 0;
  }
  let k = 0;
  let n = 0;
  for (const [i, p] of conGeo.entries()) {
    const vals = muestras[i].map(() => elev[k++]).filter((x): x is number => x != null);
    if (!vals.length) continue;
    const msnm = Math.round(vals.reduce((s, x) => s + x, 0) / vals.length);
    await db.update(schema.potreros).set({ altitudMsnm: msnm }).where(and(eq(schema.potreros.id, p.id), eq(schema.potreros.orgId, orgId)));
    n++;
  }
  if (n) await altitudFincasDesdeMapa(orgId, false);
  return n;
}

/**
 * Altitud de cada finca como promedio de sus potreros (ponderado por área).
 * `forzar`: también reemplaza la altitud que ya tenga la finca.
 */
export async function altitudFincasDesdeMapa(orgId: string, forzar: boolean) {
  const { rows } = await db.execute<{ finca_id: string; msnm: number | null }>(sql`
    select finca_id, round(sum(altitud_msnm * coalesce(area_ha, 1)) / nullif(sum(coalesce(area_ha, 1)), 0))::int as msnm
      from potreros where org_id = ${orgId} and altitud_msnm is not null group by finca_id`);
  let n = 0;
  for (const r of rows) {
    if (r.msnm == null) continue;
    await db
      .update(schema.fincas)
      .set({ altitudMsnm: r.msnm })
      .where(and(eq(schema.fincas.id, r.finca_id), eq(schema.fincas.orgId, orgId), forzar ? sql`true` : sql`${schema.fincas.altitudMsnm} is null`));
    n++;
  }
  return n;
}
