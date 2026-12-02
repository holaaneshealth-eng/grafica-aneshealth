import { Router } from "express";
import { audit, dbFeatures } from "../db";
import { inductionTemplates, type InductionTemplateRow } from "../repo";
import { authGuard, csrfGuard, requireAdmin, requirePasswordChanged } from "../middleware";
import { newId } from "../domain";
import { createInductionTemplateSchema, updateInductionTemplateSchema, inductionTemplateDrugSchema } from "../validation";
import { z } from "zod";

export const inductionTemplatesRouter = Router();

// Cualquier usuario autenticado puede CONSULTAR las plantillas (se usan al administrar
// fármacos). Solo el administrador puede crear/editar/borrar (Admin → Ajustes).
inductionTemplatesRouter.use(authGuard, requirePasswordChanged);

// Guard de disponibilidad: si la migración no se aplicó, la función queda desactivada.
function ensureEnabled(res: import("express").Response): boolean {
  if (!dbFeatures.inductionTemplates) {
    res.status(503).json({ error: "Las plantillas de inducción no están disponibles en el servidor.", code: "TEMPLATES_UNAVAILABLE" });
    return false;
  }
  return true;
}

type TemplateDrugDto = z.infer<typeof inductionTemplateDrugSchema>;

interface TemplateDto {
  id: string;
  name: string;
  drugs: TemplateDrugDto[];
}

function toDto(r: InductionTemplateRow): TemplateDto {
  let drugs: TemplateDrugDto[] = [];
  try {
    const a = JSON.parse(r.drugs);
    if (Array.isArray(a)) {
      drugs = a
        .map((d) => inductionTemplateDrugSchema.safeParse(d))
        .filter((p): p is { success: true; data: TemplateDrugDto } => p.success)
        .map((p) => p.data);
    }
  } catch {
    /* JSON inválido: lista vacía */
  }
  return { id: r.id, name: r.name, drugs };
}

inductionTemplatesRouter.get("/", async (_req, res, next) => {
  try {
    // Si la tabla no se pudo crear, la app sigue funcionando sin plantillas (lista vacía).
    if (!dbFeatures.inductionTemplates) {
      res.json({ templates: [] });
      return;
    }
    res.json({ templates: (await inductionTemplates.all()).map(toDto) });
  } catch (err) {
    next(err);
  }
});

inductionTemplatesRouter.post("/", requireAdmin, csrfGuard, async (req, res, next) => {
  try {
    if (!ensureEnabled(res)) return;
    const parsed = createInductionTemplateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Datos inválidos", detail: parsed.error.issues[0]?.message });
      return;
    }
    const name = parsed.data.name.trim();
    if (!name) {
      res.status(400).json({ error: "El nombre es obligatorio" });
      return;
    }
    const existing = await inductionTemplates.byNameCI(name);
    if (existing) {
      res.status(409).json({ error: "Ya existe una plantilla con ese nombre" });
      return;
    }
    const id = newId();
    await inductionTemplates.insert({
      id,
      name,
      drugs: JSON.stringify(parsed.data.drugs),
      createdBy: req.user!.id,
      createdAt: new Date().toISOString(),
    });
    audit({ userId: req.user!.id, username: req.user!.username, action: "INDUCTION_TEMPLATE_ADDED", targetType: "template", targetId: name, ip: req.ip });
    const saved = await inductionTemplates.byId(id);
    res.status(201).json({ template: saved ? toDto(saved) : { id, name, drugs: parsed.data.drugs } });
  } catch (err) {
    next(err);
  }
});

inductionTemplatesRouter.patch("/:id", requireAdmin, csrfGuard, async (req, res, next) => {
  try {
    if (!ensureEnabled(res)) return;
    const parsed = updateInductionTemplateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Datos inválidos", detail: parsed.error.issues[0]?.message });
      return;
    }
    const t = await inductionTemplates.byId(req.params.id);
    if (!t) {
      res.status(404).json({ error: "Plantilla no encontrada" });
      return;
    }
    const name = parsed.data.name?.trim();
    if (name) {
      const clash = await inductionTemplates.byNameCI(name);
      if (clash && clash.id !== t.id) {
        res.status(409).json({ error: "Ya existe una plantilla con ese nombre" });
        return;
      }
    }
    await inductionTemplates.update(t.id, {
      name,
      drugs: parsed.data.drugs ? JSON.stringify(parsed.data.drugs) : undefined,
    });
    audit({ userId: req.user!.id, username: req.user!.username, action: "INDUCTION_TEMPLATE_UPDATED", targetType: "template", targetId: name ?? t.name, ip: req.ip });
    const saved = await inductionTemplates.byId(t.id);
    res.json({ template: saved ? toDto(saved) : toDto(t) });
  } catch (err) {
    next(err);
  }
});

inductionTemplatesRouter.delete("/:id", requireAdmin, csrfGuard, async (req, res, next) => {
  try {
    if (!ensureEnabled(res)) return;
    await inductionTemplates.remove(req.params.id);
    audit({ userId: req.user!.id, username: req.user!.username, action: "INDUCTION_TEMPLATE_REMOVED", targetType: "template", targetId: req.params.id, ip: req.ip });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
