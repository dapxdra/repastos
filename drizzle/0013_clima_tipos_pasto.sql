CREATE TABLE "clima_diario" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"finca_id" uuid NOT NULL,
	"fecha" date NOT NULL,
	"lluvia_mm" numeric(6, 1),
	"t_max" numeric(4, 1),
	"t_min" numeric(4, 1),
	"eto_mm" numeric(4, 1),
	"elevacion_ref" integer,
	"pronostico" boolean DEFAULT false NOT NULL,
	"actualizado_en" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tipos_pasto" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"nombre" text NOT NULL,
	"base" text DEFAULT 'natural' NOT NULL,
	"creado_en" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clima_diario" ADD CONSTRAINT "clima_diario_org_id_organizaciones_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizaciones"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clima_diario" ADD CONSTRAINT "clima_diario_finca_id_fincas_id_fk" FOREIGN KEY ("finca_id") REFERENCES "public"."fincas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tipos_pasto" ADD CONSTRAINT "tipos_pasto_org_id_organizaciones_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizaciones"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "clima_org_idx" ON "clima_diario" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "clima_finca_fecha_uq" ON "clima_diario" USING btree ("finca_id","fecha");--> statement-breakpoint
CREATE UNIQUE INDEX "tipos_pasto_org_nombre_uq" ON "tipos_pasto" USING btree ("org_id","nombre");