import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { puede, requireOrg } from "@/lib/tenant";
import { modulosDeOrg, potrerosConForraje, tiposPastoDeOrg, zonasDeOrg } from "@/lib/consultas";
import { detalleEstado, hoyCR } from "@/lib/dominio";
import { MapaPotreros } from "@/components/mapa-potreros";
import { PageHeader } from "@/components/ui";
import {
  actualizarZona,
  asignarModulosMapa,
  crearPotrero,
  crearZona,
  editarPotreros,
  eliminarZona,
  guardarGeometria,
  guardarGeometriaZona,
  guardarTipoPasto,
  importarPotreros,
} from "../actions";

export const metadata = { title: "Mapa" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function Mapa({ params, searchParams }: PageProps<"/app/[slug]/mapa">) {
  const { slug } = await params;
  const { color, asignar, sel } = (await searchParams) as { color?: string; asignar?: string; sel?: string };
  const { org, rol } = await requireOrg(slug);
  const esAdmin = puede(rol, "administrador");
  const [potreros, modulos, fincas, zonas, tipos] = await Promise.all([
    potrerosConForraje(org.id, { geometria: true }).then((r) => r.potreros),
    modulosDeOrg(org.id),
    db.select({ id: schema.fincas.id, nombre: schema.fincas.nombre }).from(schema.fincas).where(eq(schema.fincas.orgId, org.id)).orderBy(schema.fincas.nombre),
    zonasDeOrg(org.id),
    tiposPastoDeOrg(org.id),
  ]);
  const nombreFinca = new Map(fincas.map((f) => [f.id, f.nombre]));
  const ids = new Set(potreros.map((p) => p.id));
  const seleccionInicial = (sel ?? "").split(",").filter((x) => UUID.test(x) && ids.has(x));

  return (
    <>
      <PageHeader
        titulo="Mapa de potreros"
        descripcion="Vista satelital coloreada por estado. Dibuja, edita o importa los límites (KML, KMZ, Shapefile, GeoJSON o GPX); selecciona varios potreros para cambiarlos a la vez o compararlos."
      />
      <MapaPotreros
        slug={slug}
        hoy={hoyCR()}
        colorInicial={color === "prioridad" || color === "modulo" ? color : "estado"}
        unidad={org.unidadArea}
        fincas={fincas}
        modulos={modulos.map((m) => ({ id: m.id, nombre: m.nombre, color: m.color }))}
        editable={esAdmin}
        crearPotrero={crearPotrero.bind(null, slug)}
        guardarGeometria={guardarGeometria.bind(null, slug)}
        importarPotreros={importarPotreros.bind(null, slug)}
        crearZona={crearZona.bind(null, slug)}
        actualizarZona={actualizarZona.bind(null, slug)}
        guardarGeometriaZona={guardarGeometriaZona.bind(null, slug)}
        eliminarZona={eliminarZona.bind(null, slug)}
        asignarModulos={asignarModulosMapa.bind(null, slug)}
        asignarInicial={asignar === "1" && esAdmin && modulos.length > 0}
        tiposPasto={tipos.opciones.map(({ nombre, base, propio }) => ({ nombre, base, propio }))}
        guardarTipoPasto={esAdmin ? guardarTipoPasto.bind(null, slug) : undefined}
        editarPotreros={esAdmin ? editarPotreros.bind(null, slug) : undefined}
        seleccionInicial={seleccionInicial}
        zonas={zonas.map((z) => ({ id: z.id, nombre: z.nombre, tipo: z.tipo, areaHa: z.areaHa, geometria: z.geometria, anchoM: z.anchoM, largoM: z.largoM, fincaNombre: nombreFinca.get(z.fincaId) ?? "" }))}
        potreros={potreros.map((p) => ({
          id: p.id,
          nombre: p.nombre,
          fincaNombre: p.fincaNombre,
          estado: p.estado,
          areaHa: p.areaHa,
          areaUtilHa: p.areaUtilHa,
          tipoPasto: p.tipoPasto,
          geometria: p.geometria,
          detalle: detalleEstado(p),
          modulo: p.modulo,
          prioridad: p.prioridad,
          cobertura: p.est.cobertura,
          altitudMsnm: p.altitudMsnm,
          diasDescanso: p.diasDescansoObjetivo,
          diasOcupacion: p.diasOcupacionObjetivo,
          listoEl: p.pred.listoEl,
          pasaEl: p.pred.pasaEl,
        }))}
      />
    </>
  );
}
