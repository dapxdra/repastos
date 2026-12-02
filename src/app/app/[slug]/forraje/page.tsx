import Link from "next/link";
import { eq } from "drizzle-orm";
import { BarChart3, CalendarCheck, CloudRain, CloudSun, Gauge, Leaf, Scale, Sprout, Thermometer, TrendingUp } from "lucide-react";
import { db, schema } from "@/db";
import { requireOrg } from "@/lib/tenant";
import { modulosDeOrg, potrerosConForraje } from "@/lib/consultas";
import { diasEntre, formatArea, fechaCortaCR, formatNum, hoyCR, plural, porUnidadTasa, sumarDias, unidadTasa } from "@/lib/dominio";
import { APROVECHAMIENTO, PRIORIDADES, REGIMENES_LLUVIA, temperaturaDia, temperaturaPorAltitud } from "@/lib/forraje";
import { demandaDeLote } from "@/lib/plan";
import { Card, EstadoBadge, ModuloChip, PageHeader, Stat, Tabla, Vacio } from "@/components/ui";
import { CunaForrajera } from "@/components/cuna-forrajera";

export const metadata = { title: "Forraje" };

const FUENTE = { aforo: "Aforo medido", modelo: "Automático", sin_datos: "—" } as const;

export default async function Forraje({ params, searchParams }: PageProps<"/app/[slug]/forraje">) {
  const { slug } = await params;
  const { modulo: moduloSel } = (await searchParams) as { modulo?: string };
  const { org } = await requireOrg(slug);
  const u = org.unidadArea;
  const [{ potreros: todos, climas }, modulos, lotes, fincas] = await Promise.all([
    potrerosConForraje(org.id),
    modulosDeOrg(org.id),
    db.select().from(schema.lotes).where(eq(schema.lotes.orgId, org.id)),
    db.select({ id: schema.fincas.id, nombre: schema.fincas.nombre }).from(schema.fincas).where(eq(schema.fincas.orgId, org.id)),
  ]);

  if (todos.length === 0) {
    return (
      <>
        <PageHeader titulo="Forraje" />
        <Vacio icono={Leaf} titulo="Sin potreros" texto="Crea o importa tus potreros en el mapa para ver la cuña forrajera." />
      </>
    );
  }

  const potreros = moduloSel ? todos.filter((p) => p.moduloId === moduloSel) : todos;
  const lotesSel = moduloSel ? lotes.filter((l) => l.moduloId === moduloSel) : lotes;
  const conDato = potreros.filter((p) => p.est.cobertura != null);
  const area = conDato.reduce((s, p) => s + (p.areaUtilHa ?? 0), 0);
  const pond = (f: (p: (typeof conDato)[number]) => number) => (area > 0 ? conDato.reduce((s, p) => s + f(p) * (p.areaUtilHa ?? 0), 0) / area : null);
  const coberturaProm = pond((p) => p.est.cobertura!);
  const tasaProm = pond((p) => p.est.tasa);
  const entradaProm = pond((p) => p.est.parametros.entrada) ?? 2800;
  const residuoProm = pond((p) => p.est.parametros.residuo) ?? 1500;

  // Demanda de pasto de los lotes (kg MS/día) contra el crecimiento del área
  const demanda = lotesSel.reduce((s, l) => s + demandaDeLote(l).pasto, 0);
  const suplemento = lotesSel.reduce((s, l) => s + demandaDeLote(l).suplemento, 0);
  const crecimiento = (tasaProm ?? 0) * area;
  const forrajeCosechable = conDato.reduce((s, p) => s + (p.est.disponible ?? 0) * APROVECHAMIENTO * (p.areaUtilHa ?? 0), 0);
  const diasForraje = demanda > 0 ? forrajeCosechable / demanda : null;

  // Cuña: de mayor a menor cobertura; objetivo lineal de la entrada al residuo
  const ordenados = [...conDato].sort((a, b) => b.est.cobertura! - a.est.cobertura!);
  const barras = ordenados.map((p, i) => ({
    id: p.id,
    nombre: p.nombre,
    cobertura: p.est.cobertura!,
    objetivo: entradaProm - ((entradaProm - residuoProm) * i) / Math.max(1, ordenados.length - 1),
    estimada: p.est.fuente !== "aforo",
    prioridad: p.prioridad,
  }));
  const balanceCuna = barras.reduce((s, b, i) => s + (b.cobertura - b.objetivo) * (ordenados[i].areaUtilHa ?? 0), 0);

  const porPrioridad = (Object.keys(PRIORIDADES) as (keyof typeof PRIORIDADES)[]).map((k) => ({ k, n: potreros.filter((p) => p.prioridad === k).length })).filter((x) => x.n);
  const kgU = (kgHa: number) => porUnidadTasa(kgHa, u);
  const ut = unidadTasa(u);
  const conCalibracion = potreros.filter((p) => p.est.calibracion !== 1).length;
  const hoy = hoyCR();

  // Calendario: cuántos potreros se ponen listos cada día de las próximas 2 semanas
  const calendario = Array.from({ length: 14 }, (_, i) => {
    const fecha = sumarDias(hoy, i);
    return { fecha, ps: potreros.filter((p) => p.pred.listoEl === fecha) };
  });

  // Clima descargado de cada finca: hoy, lluvia de los últimos y próximos 7 días
  const climaHoy = fincas.flatMap((finca) => {
    const c = climas.get(finca.id);
    const dias = c?.descargado?.dias;
    if (!c || !dias?.size) return [];
    const suma = (desde: number, hasta: number) => {
      let mm = 0;
      for (let i = desde; i <= hasta; i++) mm += c.lluvia?.get(sumarDias(hoy, i)) ?? 0;
      return mm;
    };
    return [{ finca, hoyDia: dias.get(hoy), temp: temperaturaDia(hoy, c), pasados: suma(-7, -1), futuros: suma(1, 7), actualizado: c.descargado!.actualizado, pluviometro: c.diasPluviometro }];
  });

  return (
    <>
      <PageHeader
        titulo="Forraje"
        descripcion="Aforo automático de cada potrero con el clima del día descargado de internet (lluvia, temperatura y evapotranspiración), tus aforos, pastoreos y la altitud. Se recalcula solo cada día, con predicción de cuándo estará listo cada potrero."
        acciones={<Link href={`/app/${slug}/campo`} className="btn"><Sprout className="size-4" aria-hidden />Registrar aforo</Link>}
      />

      {modulos.length > 0 && (
        <nav aria-label="Filtrar por módulo" className="mb-4 flex flex-wrap gap-2">
          <Link href={`/app/${slug}/forraje`} className={`chip min-h-9 px-3 ${!moduloSel ? "bg-primary text-on-primary" : "bg-surface-2 text-muted"}`} aria-current={!moduloSel ? "page" : undefined}>Toda la ganadería</Link>
          {modulos.map((m) => (
            <Link key={m.id} href={`/app/${slug}/forraje?modulo=${m.id}`} aria-current={moduloSel === m.id ? "page" : undefined} className={`rounded-full ${moduloSel === m.id ? "ring-2 ring-foreground" : ""}`}>
              <ModuloChip modulo={m} className="min-h-9 px-3" />
            </Link>
          ))}
        </nav>
      )}

      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4">
        <Stat icono={Gauge} ayuda="Forraje en pie promedio, ponderado por área. Sale del aforo automático de cada potrero (o de su último aforo si es de los últimos 3 días)" etiqueta={`Cobertura promedio (kg MS/${ut})`} valor={formatNum(coberturaProm == null ? null : kgU(coberturaProm), 0)} detalle={`${plural(conDato.length, "potrero")} con dato de ${potreros.length}`} />
        <Stat icono={TrendingUp} tono="accent" ayuda="Cuánto crece hoy el pasto por día según la temperatura y el agua del suelo de hoy, el nitrógeno aplicado y la calibración con tus aforos" etiqueta={`Crecimiento (kg MS/${ut}/día)`} valor={formatNum(tasaProm == null ? null : kgU(tasaProm), 0)} detalle={`${formatNum(crecimiento / 1000, 1)} t MS/día en ${formatArea(area, u, 1)}`} />
        <Stat
          icono={Scale}
          tono={demanda > crecimiento ? "warning" : "primary"}
          etiqueta="Demanda de pasto"
          ayuda="Lo que comen de pasto todos los lotes por día, ya descontado lo que reemplaza el suplemento"
          valor={`${formatNum(demanda / 1000, 1)} t/día`}
          detalle={demanda === 0 ? "Registra lotes en Rotación" : demanda > crecimiento ? `Come más de lo que crece: la cobertura bajará${suplemento ? ` · suplemento ${formatNum(suplemento / 1000, 1)} t MS/día` : ""}` : `Crece más de lo que se come${suplemento ? ` · suplemento ${formatNum(suplemento / 1000, 1)} t MS/día` : ""}`}
        />
        <Stat icono={Leaf} tono="sky" ayuda="Días que alcanza el forraje cosechable sobre el residuo para la demanda actual, sin contar el rebrote" etiqueta="Días de forraje en pie" valor={formatNum(diasForraje, 0)} detalle={`${formatNum(forrajeCosechable / 1000, 1)} t MS cosechables sobre el residuo`} />
      </div>

      {climaHoy.length > 0 && (
        <Card
          titulo="Clima de la finca"
          icono={CloudSun}
          className="mt-4"
          ayuda="Descargado de Open-Meteo para el centro de cada finca y actualizado varias veces al día. Lo que anotes en el pluviómetro manda sobre la lluvia descargada"
        >
          <div className="space-y-4">
            {climaHoy.map(({ finca, hoyDia, temp, pasados, futuros, actualizado, pluviometro }) => (
              <div key={finca.id}>
                {climaHoy.length > 1 && <p className="mb-2 text-sm font-semibold">{finca.nombre}</p>}
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                  <span className="flex items-center gap-2" data-tip="Temperatura media de hoy corregida a la altitud de la finca">
                    <Thermometer className="size-4 text-accent" aria-hidden />
                    <b className="num text-lg">{formatNum(temp, 1)} °C</b>
                    {hoyDia?.tMin != null && hoyDia.tMax != null && <span className="num text-muted">({formatNum(hoyDia.tMin, 0)}–{formatNum(hoyDia.tMax, 0)} °C en la celda del modelo)</span>}
                  </span>
                  <span className="flex items-center gap-2" data-tip="Lluvia de hoy (pronóstico o medida)">
                    <CloudRain className="size-4 text-sky" aria-hidden />
                    <b className="num text-lg">{formatNum(hoyDia?.lluvia ?? 0, 1)} mm</b> hoy
                  </span>
                  <span className="num text-muted">Últimos 7 días: <b className="text-foreground">{formatNum(pasados, 0)} mm</b></span>
                  <span className="num text-muted">Próximos 7 días: <b className="text-foreground">{formatNum(futuros, 0)} mm</b></span>
                </div>
                <p className="mt-1 text-xs text-muted">
                  {pluviometro > 0 ? `Con ${plural(pluviometro, "día", "días")} de tu pluviómetro en 6 meses. ` : ""}
                  Actualizado {actualizado ? new Date(actualizado).toLocaleString("es-CR", { timeZone: "America/Costa_Rica", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—"}.
                </p>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card
        titulo="Predicción de repastos"
        icono={CalendarCheck}
        className="mt-4"
        id="prediccion"
        ayuda="Para cada potrero, esté listo o no: cuándo llega a su punto de pastoreo y cuándo se pasa, proyectando día a día con el pronóstico del clima"
      >
        <div className="mb-4 flex gap-1 overflow-x-auto pb-1" aria-label="Potreros que se ponen listos en los próximos 14 días">
          {calendario.map(({ fecha, ps }) => (
            <div key={fecha} className={`min-w-16 flex-1 rounded-lg border px-1.5 py-1 text-center ${fecha === hoy ? "border-primary bg-primary-soft" : "border-border"}`} data-tip={ps.length ? ps.map((p) => p.nombre).join(", ") : "Ninguno se pone listo este día"}>
              <p className="text-[10px] text-muted">{fecha === hoy ? "Hoy" : fechaCortaCR(fecha)}</p>
              <p className={`num font-display text-lg font-bold ${ps.length ? "" : "text-muted/50"}`}>{ps.length}</p>
            </div>
          ))}
        </div>
        <Tabla>
          <thead>
            <tr>
              <th>Potrero</th>
              <th>Estado</th>
              <th className="text-right" data-tip="Cobertura de hoy (aforo automático)">Hoy</th>
              <th data-tip="Fecha en que llega a su punto de pastoreo (cobertura u hojas)">Listo para pastorear</th>
              <th data-tip="Fecha en que pasa su punto si no se pastorea: pierde calidad">Se pasa</th>
              <th className="text-right" data-tip={`Cobertura proyectada en 14 días (kg MS/${ut})`}>En 14 d</th>
            </tr>
          </thead>
          <tbody>
            {[...potreros]
              .filter((p) => p.pred.curva.length)
              .sort((a, b) => (a.pred.listoEl ?? "9999").localeCompare(b.pred.listoEl ?? "9999") || (a.pred.pasaEl ?? "9999").localeCompare(b.pred.pasaEl ?? "9999"))
              .map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link href={`/app/${slug}/potreros/${p.id}`} className="font-medium hover:text-primary">{p.nombre}</Link>
                    {p.pred.libreEl && <span className="block text-xs text-warning">En espera hasta el {fechaCortaCR(p.pred.libreEl)}</span>}
                    {p.pred.salidaPrevista && <span className="block text-xs text-muted">Sale el {fechaCortaCR(p.pred.salidaPrevista)}</span>}
                  </td>
                  <td><EstadoBadge estado={p.estado} /></td>
                  <td className="num text-right">{formatNum(p.pred.curva[0] ? kgU(p.pred.curva[0].kg) : null, 0)}</td>
                  <td className="num">
                    {p.pred.listoEl == null ? <span className="text-muted">en más de 60 d</span> : p.pred.listoEl === hoy ? <b className="text-primary">Hoy</b> : <>{fechaCortaCR(p.pred.listoEl)} <span className="text-xs text-muted">({diasEntre(hoy, p.pred.listoEl)} d)</span></>}
                  </td>
                  <td className="num">
                    {p.pred.pasaEl == null ? <span className="text-muted">—</span> : p.pred.pasaEl <= hoy ? <b className="text-warning">Ya</b> : fechaCortaCR(p.pred.pasaEl)}
                  </td>
                  <td className="num text-right text-muted">{formatNum(p.pred.curva[14] ? kgU(p.pred.curva[14].kg) : null, 0)}</td>
                </tr>
              ))}
          </tbody>
        </Tabla>
        {potreros.some((p) => !p.pred.curva.length) && (
          <p className="hint mt-2">{plural(potreros.filter((p) => !p.pred.curva.length).length, "potrero")} sin datos para proyectar: registra un aforo o un pastoreo con salida.</p>
        )}
      </Card>

      <Card
        titulo="Cuña forrajera"
        icono={BarChart3}
        className="mt-4"
        ayuda="Potreros ordenados de más a menos pasto. La línea es lo ideal para una rotación pareja: de la cobertura de entrada al residuo"
        acciones={
          barras.length > 1 && (
            <span className={`chip ${balanceCuna >= 0 ? "bg-primary-soft text-primary-strong" : "bg-warning-soft text-warning"}`}>
              {balanceCuna >= 0 ? "Excedente" : "Faltante"} de {formatNum(Math.abs(balanceCuna) / 1000, 1)} t MS
            </span>
          )
        }
      >
        {barras.length === 0 ? (
          <Vacio icono={BarChart3} titulo="Sin datos de cobertura" texto="Registra un aforo o un pastoreo (con fecha de salida) y la cuña se arma sola." />
        ) : (
          <>
            <CunaForrajera barras={barras} slug={slug} entrada={entradaProm} residuo={residuoProm} unidad={u} />
            <p className="mt-3 text-sm text-muted">
              {balanceCuna >= 0
                ? "Hay más pasto del que pide la rotación: alarga el descanso de los potreros de abajo o corta los pasados para ensilaje o pacas."
                : "La cuña está bajo el objetivo: acorta la rotación con suplemento (ensilaje, pacas, concentrado), abona con nitrógeno o baja la carga."}
            </p>
          </>
        )}
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_320px]">
        <Card titulo="Potreros por cobertura" icono={Leaf} ayuda="Aforo automático de hoy de cada potrero, con su crecimiento, hojas y proyección a 7 días. «Aforo medido» = se midió en los últimos 3 días">
          <Tabla>
            <thead>
              <tr>
                <th>Potrero</th>
                <th className="text-right">kg MS/{ut}</th>
                <th className="text-right">Crec./día</th>
                <th className="text-right">Hojas</th>
                <th className="text-right">En 7 d</th>
                <th>Prioridad</th>
                <th>Fuente</th>
              </tr>
            </thead>
            <tbody>
              {[...potreros].sort((a, b) => b.puntaje - a.puntaje).map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link href={`/app/${slug}/potreros/${p.id}`} className="font-medium hover:text-primary">{p.nombre}</Link>
                    <span className="block text-xs text-muted">{p.est.parametros.label}</span>
                  </td>
                  <td className="num text-right font-semibold">{formatNum(p.est.cobertura == null ? null : kgU(p.est.cobertura), 0)}</td>
                  <td className="num text-right">{formatNum(kgU(p.est.tasa), 0)}</td>
                  <td className="num text-right">{p.est.hojas == null ? "—" : `${formatNum(p.est.hojas, 1)}/${p.est.parametros.hojasObjetivo}`}</td>
                  <td className="num text-right text-muted">{formatNum(p.est.en7 == null ? null : kgU(p.est.en7), 0)}</td>
                  <td>
                    <span className="chip bg-surface-2 text-foreground">
                      <span className="size-2 rounded-full" style={{ background: PRIORIDADES[p.prioridad].color }} aria-hidden />
                      {PRIORIDADES[p.prioridad].label}
                    </span>
                  </td>
                  <td className="text-xs text-muted">
                    {FUENTE[p.est.fuente]}
                    {p.est.fuente === "modelo" && p.est.diasDesdeDato != null && ` · ${p.est.diasDesdeDato} d`}
                    {p.ultimoAforo && <span className="block">Aforo {fechaCortaCR(p.ultimoAforo.fecha)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Tabla>
        </Card>

        <div className="space-y-4">
          <Card titulo="Prioridad de pastoreo" ayuda="Cuántos potreros hay en cada nivel de prioridad según el aforo automático" icono={Leaf} acciones={<Link href={`/app/${slug}/mapa?color=prioridad`} className="btn-ghost">Ver en mapa</Link>}>
            <ul className="space-y-2 text-sm">
              {porPrioridad.map(({ k, n }) => (
                <li key={k} className="flex items-start gap-2">
                  <span className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: PRIORIDADES[k].color }} aria-hidden />
                  <span className="flex-1"><b className="font-semibold">{PRIORIDADES[k].label}</b> <span className="text-muted">· {PRIORIDADES[k].descripcion}</span></span>
                  <b className="num">{n}</b>
                </li>
              ))}
            </ul>
          </Card>
          <Card titulo="Cómo se estima" ayuda="De dónde salen la cobertura y la predicción: clima descargado, altitud, aforos y pastoreos" icono={CloudSun}>
            <ul className="space-y-2 text-sm text-muted">
              {fincas.map((f) => {
                const c = climas.get(f.id);
                if (!c) return null;
                return (
                  <li key={f.id}>
                    <b className="font-semibold text-foreground">{f.nombre}</b>: {formatNum(c.altitudMsnm, 0)} msnm (~{formatNum(temperaturaPorAltitud(c.altitudMsnm), 0)} °C), {REGIMENES_LLUVIA[c.regimen].label.toLowerCase()}
                    {c.regimenEsSugerido && " (deducido de la provincia)"}
                    {c.descargado?.dias.size
                      ? `, con el clima diario descargado de internet${c.diasPluviometro ? ` y ${plural(c.diasPluviometro, "día", "días")} de tu pluviómetro` : ""}.`
                      : c.diasPluviometro
                        ? `, con ${plural(c.diasPluviometro, "día", "días")} de pluviómetro.`
                        : ", sin clima descargado ni pluviómetro: usa la estacionalidad de la zona (dibuja los potreros en el mapa para ubicar la finca)."}
                  </li>
                );
              })}
              <li>Parte del último aforo o, si no hay, del residuo que dejó el último pastoreo, y suma el crecimiento de cada día según el pasto, la temperatura real, el agua del suelo (lluvia menos evapotranspiración) y el nitrógeno aplicado.</li>
              <li>{conCalibracion > 0 ? `${plural(conCalibracion, "potrero")} ya se calibra con tus aforos.` : "Con dos aforos seguidos sin pastoreo en medio, el modelo se ajusta a cada potrero."}</li>
              <li>
                <Link href={`/app/${slug}/ajustes`} className="font-medium text-primary underline">Ajusta altitud y régimen de lluvia</Link> en cada finca.
              </li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
