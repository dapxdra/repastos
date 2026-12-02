"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fechaCortaCR, formatNum } from "@/lib/dominio";

export type SerieLinea = {
  id: string;
  nombre: string;
  /** Color CSS (var(--serie-n) o var(--primary)) */
  color: string;
  puntos: { fecha: string; valor: number | null }[];
};

type Props = {
  series: SerieLinea[];
  /** Líneas horizontales de referencia (cobertura de entrada, residuo…) */
  referencias?: { valor: number; etiqueta: string }[];
  /** Fechas destacadas con una línea vertical (hoy, listo el…) */
  marcas?: { fecha: string; etiqueta: string }[];
  /** Unidad para el eje y la viñeta, p. ej. "kg MS/ha" */
  unidad: string;
  /** Texto accesible que resume la gráfica */
  descripcion: string;
  alto?: number;
};

const M = { arriba: 12, derecha: 12, abajo: 26, izquierda: 44 };
const fechaANum = (f: string) => Date.parse(`${f}T12:00:00Z`);

/** Escala "bonita" para el eje Y: 0 a un múltiplo redondo, con 3 o 4 marcas. */
function marcasY(max: number) {
  const paso = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000].find((p) => max / p <= 4) ?? Math.ceil(max / 4);
  const tope = Math.ceil(max / paso) * paso;
  return { tope, ticks: Array.from({ length: Math.round(tope / paso) + 1 }, (_, i) => i * paso) };
}

/**
 * Gráfica de líneas en el tiempo: una o varias series (hasta 8, colores en orden fijo), líneas de referencia
 * y marcas de fecha. Al pasar el mouse (o con las flechas del teclado) una línea vertical busca la fecha más
 * cercana y la viñeta muestra el valor de todas las series. Con 2 o más series lleva leyenda; con hasta 4,
 * además, el nombre al final de cada línea. Los datos también están en la tabla de la página.
 */
export function GraficaLineas({ series, referencias = [], marcas = [], unidad, descripcion, alto = 240 }: Props) {
  const uid = useId();
  const caja = useRef<HTMLDivElement>(null);
  const [ancho, setAncho] = useState(640);
  const [idx, setIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = caja.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setAncho(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fechas = useMemo(() => [...new Set(series.flatMap((s) => s.puntos.map((p) => p.fecha)))].sort(), [series]);
  const valores = series.flatMap((s) => s.puntos.map((p) => p.valor ?? 0));
  const { tope, ticks } = marcasY(Math.max(1, ...valores, ...referencias.map((r) => r.valor)) * 1.05);
  const conEtiquetas = series.length >= 2 && series.length <= 4;
  const derecha = M.derecha + (conEtiquetas ? 88 : 0);
  const w = ancho - M.izquierda - derecha;
  const h = alto - M.arriba - M.abajo;
  const t0 = fechaANum(fechas[0] ?? "2000-01-01");
  const t1 = fechaANum(fechas.at(-1) ?? "2000-01-02");
  const x = (f: string) => M.izquierda + ((fechaANum(f) - t0) / Math.max(1, t1 - t0)) * w;
  const y = (v: number) => M.arriba + h - (v / tope) * h;
  const camino = (s: SerieLinea) => {
    let d = "";
    let abierto = false;
    for (const p of s.puntos) {
      if (p.valor == null) {
        abierto = false;
        continue;
      }
      d += `${abierto ? "L" : "M"}${x(p.fecha).toFixed(1)},${y(p.valor).toFixed(1)}`;
      abierto = true;
    }
    return d;
  };
  // Etiquetas de fecha del eje X: unas 5, repartidas
  const pasoX = Math.max(1, Math.ceil(fechas.length / Math.max(2, Math.floor(w / 90))));
  const fechaSel = idx == null ? null : fechas[idx];
  const valorEn = (s: SerieLinea, f: string) => s.puntos.find((p) => p.fecha === f)?.valor ?? null;

  const mover = (clientX: number) => {
    const r = caja.current!.getBoundingClientRect();
    const px = clientX - r.left;
    let mejor = 0;
    let dist = Infinity;
    fechas.forEach((f, i) => {
      const d = Math.abs(x(f) - px);
      if (d < dist) {
        dist = d;
        mejor = i;
      }
    });
    setIdx(mejor);
  };

  // Etiquetas directas al final de cada línea, sin encimarse
  const finales = conEtiquetas
    ? series
        .map((s) => {
          const ult = [...s.puntos].reverse().find((p) => p.valor != null);
          return { s, yv: ult ? y(ult.valor!) : 0 };
        })
        .sort((a, b) => a.yv - b.yv)
        .reduce<{ s: SerieLinea; yv: number }[]>((acc, e) => [...acc, { ...e, yv: Math.max(e.yv, (acc.at(-1)?.yv ?? -Infinity) + 13) }], [])
    : [];

  return (
    <figure className="viz">
      {series.length >= 2 && (
        <figcaption className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="Leyenda">
          {series.map((s) => (
            <span key={s.id} className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 rounded-full" style={{ background: s.color }} aria-hidden />
              {s.nombre}
            </span>
          ))}
        </figcaption>
      )}
      <div
        ref={caja}
        className="relative touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        tabIndex={0}
        role="img"
        aria-label={descripcion}
        aria-describedby={fechaSel ? `${uid}-v` : undefined}
        onPointerMove={(e) => mover(e.clientX)}
        onPointerLeave={() => setIdx(null)}
        onBlur={() => setIdx(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") setIdx((i) => Math.min(fechas.length - 1, (i ?? -1) + 1));
          else if (e.key === "ArrowLeft") setIdx((i) => Math.max(0, (i ?? fechas.length) - 1));
          else if (e.key === "Escape") setIdx(null);
          else return;
          e.preventDefault();
        }}
      >
        <svg width={ancho} height={alto} className="block max-w-full overflow-visible" aria-hidden>
          {/* Cuadrícula y eje Y, discretos */}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={M.izquierda} x2={M.izquierda + w} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth={1} />
              <text x={M.izquierda - 6} y={y(t)} dy="0.32em" textAnchor="end" className="num fill-[var(--muted)] text-[10px]">
                {formatNum(t, 0)}
              </text>
            </g>
          ))}
          {fechas.map((f, i) =>
            i % pasoX === 0 ? (
              <text key={f} x={x(f)} y={alto - 8} textAnchor="middle" className="fill-[var(--muted)] text-[10px]">
                {fechaCortaCR(f)}
              </text>
            ) : null,
          )}
          {referencias.map((r) => (
            <g key={r.etiqueta}>
              <line x1={M.izquierda} x2={M.izquierda + w} y1={y(r.valor)} y2={y(r.valor)} stroke="var(--foreground)" strokeOpacity={0.55} strokeWidth={1} strokeDasharray="5 4" />
              <text x={M.izquierda + 4} y={y(r.valor) - 4} className="fill-[var(--muted)] text-[10px]">
                {r.etiqueta}
              </text>
            </g>
          ))}
          {marcas.map((m) => (
            <g key={`${m.fecha}-${m.etiqueta}`}>
              <line x1={x(m.fecha)} x2={x(m.fecha)} y1={M.arriba} y2={M.arriba + h} stroke="var(--muted)" strokeWidth={1} strokeDasharray="2 3" />
              <text x={x(m.fecha) + 3} y={M.arriba + 9} className="fill-[var(--muted)] text-[10px]">
                {m.etiqueta}
              </text>
            </g>
          ))}
          {series.map((s) => (
            <path key={s.id} d={camino(s)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {finales.map(({ s, yv }) => (
            <text key={s.id} x={M.izquierda + w + 6} y={yv} dy="0.32em" className="fill-[var(--foreground)] text-[10px] font-medium">
              {s.nombre.length > 14 ? `${s.nombre.slice(0, 13)}…` : s.nombre}
            </text>
          ))}
          {fechaSel && (
            <g>
              <line x1={x(fechaSel)} x2={x(fechaSel)} y1={M.arriba} y2={M.arriba + h} stroke="var(--foreground)" strokeOpacity={0.4} strokeWidth={1} />
              {series.map((s) => {
                const v = valorEn(s, fechaSel);
                return v == null ? null : <circle key={s.id} cx={x(fechaSel)} cy={y(v)} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} />;
              })}
            </g>
          )}
        </svg>
        {fechaSel && (
          <div
            id={`${uid}-v`}
            role="status"
            className="pointer-events-none absolute top-1 z-10 min-w-36 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs shadow-lg"
            style={{ left: Math.min(Math.max(0, x(fechaSel) + 10), ancho - 170) }}
          >
            <p className="mb-1 font-semibold text-muted">{fechaCortaCR(fechaSel)}</p>
            {series.map((s) => {
              const v = valorEn(s, fechaSel);
              return (
                <p key={s.id} className="flex items-center gap-2">
                  <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden />
                  <b className="num">{v == null ? "—" : formatNum(v, 0)}</b>
                  <span className="truncate text-muted">{series.length > 1 ? s.nombre : unidad}</span>
                </p>
              );
            })}
          </div>
        )}
      </div>
    </figure>
  );
}
