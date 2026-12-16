import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from './helpers/request.js';
import { createApp, prisma } from '../index.js';

// Characterization tests for the evaluation endpoints. These lock in the
// CURRENT correct behavior of the highest-risk write paths in index.js
// (GET/PUT /collaborators/:id/skills, POST/GET/DELETE /evaluations) so that the
// Prisma 6->7 migration and the demo-mode hardening can't silently regress
// them. Auth is open in tests (no admin password configured).

describe('Evaluation endpoints', () => {
  let app;
  let collab;

  beforeEach(async () => {
    app = createApp();

    // setup.js does not clean systemConfig; clear any leftover admin password
    // so authMiddleware runs in open (no-password / desktop) mode for these tests.
    await prisma.systemConfig.deleteMany();

    await prisma.category.create({ data: { id: 1, nombre: 'Backend', abrev: 'BE' } });
    await prisma.skill.create({ data: { id: 1, nombre: 'Node.js', categoriaId: 1 } });
    await prisma.skill.create({ data: { id: 2, nombre: 'SQL', categoriaId: 1 } });
    // Role profile assigns criticidad 'C' to skill 1 only.
    await prisma.roleProfile.create({
      data: { rol: 'Developer', skills: JSON.stringify({ 1: 'C' }) },
    });
    collab = await prisma.collaborator.create({
      data: { nombre: 'Ana', rol: 'Developer', esDemo: false },
    });
  });

  // #153: the PUT wrote levels nothing showed once a person had an evaluation.
  describe('PUT /api/collaborators/:id/skills', () => {
    it('is retired with 410 and points to POST /api/evaluations', async () => {
      const res = await request(app)
        .put(`/api/collaborators/${collab.id}/skills`)
        .send({ 1: { nivel: 3, frecuencia: 'D' } });

      expect(res.status).toBe(410);
      expect(res.body.message).toMatch('POST /api/evaluations');
      expect(await prisma.assessment.count()).toBe(0);
    });
  });

  describe('GET /api/collaborators/:id/skills', () => {
    it('returns the latest evaluation, not a stale current row', async () => {
      await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 4, frecuencia: 'D' } } });
      await prisma.assessment.updateMany({
        where: { collaboratorId: collab.id, evaluationSessionId: null },
        data: { nivel: 1 },
      });

      const res = await request(app).get(`/api/collaborators/${collab.id}/skills`);

      expect(res.body).toEqual({ 1: { nivel: 4, frecuencia: 'D' } });
    });

    it('leaves archived skills out', async () => {
      await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 4, frecuencia: 'D' }, 2: { nivel: 3, frecuencia: 'S' } } });
      await prisma.skill.update({ where: { id: 2 }, data: { isActive: false } });

      const res = await request(app).get(`/api/collaborators/${collab.id}/skills`);

      expect(Object.keys(res.body)).toEqual(['1']);
    });
  });

  // #153: 1.5.x could save a partial evaluation; the form starts from /api/data.
  describe('GET /api/data current levels', () => {
    it('completes a partial latest evaluation with the last known level of each skill', async () => {
      await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 2, frecuencia: 'D' }, 2: { nivel: 3, frecuencia: 'S' } } });
      // A later session with only skill 1, as 1.5.x saved them.
      const partial = await prisma.evaluationSession.create({
        data: { collaboratorId: collab.id, evaluatedAt: new Date(Date.now() + 60_000) },
      });
      await prisma.assessment.create({
        data: { collaboratorId: collab.id, skillId: 1, nivel: 4, frecuencia: 'D', criticidad: 'C', evaluationSessionId: partial.id },
      });

      const res = await request(app).get('/api/data');
      const ana = res.body.collaborators.find((c) => c.id === collab.id);

      expect(ana.skills['1'].nivel).toBe(4);
      expect(ana.skills['2'].nivel).toBe(3);
    });
  });

  describe('GET /api/data average', () => {
    // #177: promedio is weighted by importance in the current role (C 3, I 2, D 1).
    it('weights promedio by importance and leaves N/A out', async () => {
      await prisma.roleProfile.update({ where: { rol: 'Developer' }, data: { skills: JSON.stringify({ 1: 'C', 2: 'D' }) } });
      await prisma.skill.create({ data: { id: 3, nombre: 'Go', categoriaId: 1 } });
      await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 2, frecuencia: 'D' }, 2: { nivel: 5, frecuencia: 'S' }, 3: { nivel: 5, frecuencia: 'S' } } });

      const res = await request(app).get('/api/data');
      const ana = res.body.collaborators.find((c) => c.id === collab.id);

      // (2×3 + 5×1) / 4 = 2.75 -> 2.8; skill 3 is not in the profile (N/A)
      expect(ana.promedio).toBe(2.8);
    });

    // 0 ("No Knowledge") is a real average; null means no level counts.
    it('sends 0 for levels of 0 and null when no level counts', async () => {
      await prisma.roleProfile.update({ where: { rol: 'Developer' }, data: { skills: JSON.stringify({ 1: 'C', 2: 'N' }) } });
      const other = await prisma.collaborator.create({ data: { nombre: 'Luis', rol: 'Developer' } });
      await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 0, frecuencia: 'N' } } });
      await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: other.id, skills: { 2: { nivel: 4, frecuencia: 'S' } } });

      const res = await request(app).get('/api/data');
      const byId = new Map(res.body.collaborators.map((c) => [c.id, c.promedio]));

      expect(byId.get(collab.id)).toBe(0);
      expect(byId.get(other.id)).toBeNull(); // only an N/A skill
    });
  });

  describe('POST /api/evaluations', () => {
    it('creates a session and returns a uuid', async () => {
      const res = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 4, frecuencia: 'D' } } });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(typeof res.body.uuid).toBe('string');

      const session = await prisma.evaluationSession.findUnique({
        where: { uuid: res.body.uuid },
        include: { assessments: true },
      });
      expect(session).not.toBeNull();
      // session-linked assessment
      expect(session.assessments.length).toBe(1);
      expect(session.assessments[0].nivel).toBe(4);
      // also mirrors into the current assessment (snapshotId null)
      const current = await prisma.assessment.findFirst({
        where: { collaboratorId: collab.id, skillId: 1, snapshotId: null, evaluationSessionId: null },
      });
      expect(current).not.toBeNull();
      expect(current.nivel).toBe(4);
    });

    // Each evaluation keeps its own levels. The "current" row used to be looked up
    // without excluding session rows, so it matched the first evaluation's row and
    // every later evaluation rewrote it.
    it('keeps the levels of earlier evaluations', async () => {
      const levels = [2, 4, 5];
      const uuids = [];
      for (const nivel of levels) {
        const res = await request(app)
          .post('/api/evaluations')
          .send({ collaboratorId: collab.id, skills: { 1: { nivel, frecuencia: 'D' } } });
        expect(res.status).toBe(200);
        uuids.push(res.body.uuid);
      }

      for (const [i, uuid] of uuids.entries()) {
        const res = await request(app).get(`/api/evaluations/${uuid}`);
        expect(res.body.skills['1'].nivel).toBe(levels[i]);
      }

      const data = await request(app).get('/api/data');
      const ana = data.body.collaborators.find((c) => c.id === collab.id);
      expect(ana.skills['1'].nivel).toBe(5);

      const current = await prisma.assessment.findMany({
        where: { collaboratorId: collab.id, skillId: 1, evaluationSessionId: null },
      });
      expect(current.map((a) => a.nivel)).toEqual([5]);
    });

    it('refuses to evaluate an archived collaborator (#153)', async () => {
      await prisma.collaborator.update({ where: { id: collab.id }, data: { isActive: false } });

      const res = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 4, frecuencia: 'D' } } });

      expect(res.status).toBe(409);
      expect(await prisma.evaluationSession.count()).toBe(0);
    });

    // #153: an archived skill is not in the form; its level must survive the next evaluation.
    it('carries the level of an archived skill into the new evaluation', async () => {
      await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 2, frecuencia: 'D' }, 2: { nivel: 3, frecuencia: 'S' } } });
      await prisma.skill.update({ where: { id: 2 }, data: { isActive: false } });

      const res = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 4, frecuencia: 'D' } } });
      const session = await prisma.evaluationSession.findUnique({
        where: { uuid: res.body.uuid },
        include: { assessments: true },
      });

      const levels = Object.fromEntries(session.assessments.map((a) => [a.skillId, a.nivel]));
      expect(levels).toEqual({ 1: 4, 2: 3 });
    });

    it('returns 400 without a collaboratorId', async () => {
      const res = await request(app).post('/api/evaluations').send({ skills: {} });
      expect(res.status).toBe(400);
    });

    it('returns 404 for a nonexistent collaborator', async () => {
      const res = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: 99999, skills: {} });
      expect(res.status).toBe(404);
    });

    it('snapshots the collaborator name and role on the session', async () => {
      const res = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: {} });
      const session = await prisma.evaluationSession.findUnique({ where: { uuid: res.body.uuid } });
      expect(session.collaboratorNombre).toBe('Ana');
      expect(session.collaboratorRol).toBe('Developer');
    });

    it('silently skips invalid skills but still creates the session', async () => {
      const res = await request(app)
        .post('/api/evaluations')
        .send({
          collaboratorId: collab.id,
          skills: {
            1: { nivel: 9, frecuencia: 'D' }, // invalid level -> skipped
            2: { nivel: 3, frecuencia: 'S' }, // valid
          },
        });
      const session = await prisma.evaluationSession.findUnique({
        where: { uuid: res.body.uuid },
        include: { assessments: true },
      });
      expect(session.assessments.length).toBe(1);
      expect(session.assessments[0].skillId).toBe(2);
    });

    // A frequency without a level is not an evaluation: no row at level 0.
    it('skips a skill sent without a level', async () => {
      const res = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 3, frecuencia: 'D' }, 2: { frecuencia: 'S' } } });

      const session = await prisma.evaluationSession.findUnique({
        where: { uuid: res.body.uuid },
        include: { assessments: true },
      });
      expect(session.assessments.map((a) => a.skillId)).toEqual([1]);
    });

    it('records a role-change note when the role differs from the last session', async () => {
      // Prior session captured the collaborator as a 'Junior'
      await prisma.evaluationSession.create({
        data: { collaboratorId: collab.id, collaboratorNombre: 'Ana', collaboratorRol: 'Junior' },
      });
      const res = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: {} });
      const session = await prisma.evaluationSession.findUnique({ where: { uuid: res.body.uuid } });
      expect(session.notes).toContain('Role change: Junior → Developer');
    });
  });

  describe('GET /api/collaborators/:id/evaluations', () => {
    it('lists sessions newest-first with assessment counts', async () => {
      const first = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 3, frecuencia: 'D' } } });
      const second = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: {} });

      const res = await request(app).get(`/api/collaborators/${collab.id}/evaluations`);
      expect(res.status).toBe(200);
      expect(res.body.length).toBe(2);
      // newest first
      expect(res.body[0].uuid).toBe(second.body.uuid);
      expect(res.body[1].uuid).toBe(first.body.uuid);
      expect(res.body[1].assessmentCount).toBe(1);
    });
  });

  describe('GET /api/evaluations/:uuid', () => {
    it('returns the session with a skills map', async () => {
      const created = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 4, frecuencia: 'D' } } });

      const res = await request(app).get(`/api/evaluations/${created.body.uuid}`);
      expect(res.status).toBe(200);
      expect(res.body.uuid).toBe(created.body.uuid);
      expect(res.body.skills['1'].nivel).toBe(4);
      expect(res.body.skills['1'].skillName).toBe('Node.js');
      expect(res.body.skills['1'].categoryName).toBe('Backend');
    });

    it('returns 404 for an unknown uuid', async () => {
      const res = await request(app).get('/api/evaluations/does-not-exist');
      expect(res.status).toBe(404);
    });
  });

  describe('DELETE /api/evaluations/:uuid', () => {
    it('deletes the session and its linked assessments', async () => {
      const created = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 4, frecuencia: 'D' } } });
      const uuid = created.body.uuid;

      const res = await request(app).delete(`/api/evaluations/${uuid}`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      const session = await prisma.evaluationSession.findUnique({ where: { uuid } });
      expect(session).toBeNull();
      const linked = await prisma.assessment.findMany({ where: { evaluationSessionId: { not: null } } });
      expect(linked.length).toBe(0);
    });

    it('moves "last evaluated" back to the latest evaluation left, or clears it (#164)', async () => {
      const first = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 2, frecuencia: 'S' } } });
      await prisma.evaluationSession.update({
        where: { uuid: first.body.uuid },
        data: { evaluatedAt: new Date('2026-01-10T00:00:00Z') },
      });
      const second = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 4, frecuencia: 'D' } } });

      await request(app).delete(`/api/evaluations/${second.body.uuid}`);
      const afterOne = await prisma.collaborator.findUnique({ where: { id: collab.id } });
      expect(afterOne.lastEvaluated.toISOString()).toBe('2026-01-10T00:00:00.000Z');

      await request(app).delete(`/api/evaluations/${first.body.uuid}`);
      const afterBoth = await prisma.collaborator.findUnique({ where: { id: collab.id } });
      expect(afterBoth.lastEvaluated).toBeNull();
    });

    it('changes nothing when part of the delete fails', async () => {
      const created = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 4, frecuencia: 'D' } } });
      const before = await prisma.assessment.count({ where: { evaluationSession: { uuid: created.body.uuid } } });
      const realTx = prisma.$transaction.bind(prisma);
      // The route's transaction, made to fail after its first delete.
      const spy = vi.spyOn(prisma, '$transaction').mockImplementationOnce(() => realTx(async (tx) => {
        await tx.assessment.deleteMany({ where: { evaluationSession: { uuid: created.body.uuid } } });
        throw new Error('disk I/O error');
      }));

      const res = await request(app).delete(`/api/evaluations/${created.body.uuid}`);

      expect(res.status).toBe(500);
      expect(spy).toHaveBeenCalled();
      expect(await prisma.evaluationSession.findUnique({ where: { uuid: created.body.uuid } })).not.toBeNull();
      expect(await prisma.assessment.count({ where: { evaluationSession: { uuid: created.body.uuid } } })).toBe(before);
      // Later tests get the real transaction back. mockRestore() leaves $transaction
      // undefined on the Prisma client, so the spy forwards to it instead.
      spy.mockImplementation((...args) => realTx(...args));
    });

    // #153: suggested goals and the API read the current rows; they must not keep the deleted levels.
    it('puts the current levels back to the evaluation left, or removes them', async () => {
      const first = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 2, frecuencia: 'S' } } });
      await prisma.evaluationSession.update({
        where: { uuid: first.body.uuid },
        data: { evaluatedAt: new Date('2026-01-10T00:00:00Z') },
      });
      const second = await request(app)
        .post('/api/evaluations')
        .send({ collaboratorId: collab.id, skills: { 1: { nivel: 4, frecuencia: 'D' }, 2: { nivel: 5, frecuencia: 'D' } } });
      const current = () => prisma.assessment.findMany({
        where: { collaboratorId: collab.id, snapshotId: null, evaluationSessionId: null },
        orderBy: { skillId: 'asc' },
      });

      await request(app).delete(`/api/evaluations/${second.body.uuid}`);
      expect((await current()).map((a) => [a.skillId, a.nivel, a.frecuencia])).toEqual([[1, 2, 'S']]);

      await request(app).delete(`/api/evaluations/${first.body.uuid}`);
      expect(await current()).toEqual([]);
    });

    it('returns 404 for an unknown uuid', async () => {
      const res = await request(app).delete('/api/evaluations/does-not-exist');
      expect(res.status).toBe(404);
    });
  });
});
