import type { FastifyInstance } from 'fastify';
import { TemplateScaffoldSchema, type ApiError } from '@thiran/shared';
import type { AppConfig } from '../config.js';
import type { Store } from '../store/types.js';
import {
  getTemplate,
  listTemplates,
  ScaffoldError,
  scaffoldTemplate,
} from '../templates/registry.js';

export function registerTemplateRoutes(
  app: FastifyInstance,
  store: Store,
  config: AppConfig,
): void {
  app.get('/api/templates', async () => listTemplates());

  app.post('/api/templates/scaffold', async (req, reply) => {
    const parsed = TemplateScaffoldSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: 'validation_error',
        message: 'Some fields are invalid.',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      } satisfies ApiError);
    }

    const { templateId, name, description, workspacePath } = parsed.data;
    const tpl = getTemplate(templateId);
    if (!tpl) {
      return reply
        .status(404)
        .send({ error: 'not_found', message: 'Template not found.' } satisfies ApiError);
    }

    // Fail before writing files if a project with this name already exists.
    const existing = (await store.listProjects()).find(
      (p) => p.name.toLowerCase() === name.toLowerCase(),
    );
    if (existing) {
      return reply.status(409).send({
        error: 'conflict',
        message: `Project "${name}" already exists.`,
      } satisfies ApiError);
    }

    let scaffolded: { root: string; files: string[] };
    try {
      scaffolded = await scaffoldTemplate({
        templateId,
        projectName: name,
        targetPath: workspacePath,
        allowedRoots: config.WORKSPACE_ROOTS,
      });
    } catch (e) {
      if (e instanceof ScaffoldError) {
        const status =
          e.code === 'not_allowed'
            ? 403
            : e.code === 'folder_not_empty'
              ? 409
              : e.code === 'not_found'
                ? 404
                : 400;
        return reply.status(status).send({ error: e.code, message: e.message } satisfies ApiError);
      }
      throw e;
    }

    const project = await store.createProject({
      name,
      description: description || tpl.description,
      techStack: tpl.techStack,
      workspacePath: scaffolded.root,
      commands: tpl.commands,
    });

    await app.audit.record({
      actor: 'owner',
      action: 'template.scaffolded',
      projectId: project.id,
      targetType: 'project',
      targetId: project.id,
      detail: {
        templateId,
        name: project.name,
        workspacePath: scaffolded.root,
        fileCount: scaffolded.files.length,
      },
    });

    return reply.status(201).send(project);
  });
}
