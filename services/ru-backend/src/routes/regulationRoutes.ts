import type { Express } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware';
import { personalDb } from '../db/personalDb';

const regulationInput = z.object({
  section: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(140),
  body: z.string().trim().min(1).max(5000),
  important: z.boolean(),
});
const revision = z.number().int().positive().max(2_147_483_647);
const pathId = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(revision);
const updateInput = regulationInput.extend({ revision });
const columns = 'id, section, title, body, important, revision';
const staleMessage = 'Пункт уже изменён или удалён. Обновите регламент.';

export const registerRegulationRoutes = (app: Express) => {
  app.get('/api/regulations', requireAuth, async (_req, res) => {
    try {
      const { rows } = await personalDb.query(`SELECT ${columns} FROM seller_regulations ORDER BY id`);
      res.set('Cache-Control', 'no-store').json({ regulations: rows });
    } catch (error) {
      console.error('Failed to load seller regulations:', error);
      res.status(500).json({ message: 'Не удалось загрузить регламент.' });
    }
  });

  app.post('/api/regulations', requireAuth, requireRole('manager'), async (req, res) => {
    const input = regulationInput.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ message: 'Заполните раздел, название и текст обязанности.' });
      return;
    }
    const { section, title, body, important } = input.data;
    try {
      const { rows } = await personalDb.query(
        `INSERT INTO seller_regulations (section, title, body, important)
         VALUES ($1, $2, $3, $4) RETURNING ${columns}`, [section, title, body, important],
      );
      res.status(201).json({ regulation: rows[0] });
    } catch (error) {
      console.error('Failed to create seller regulation:', error);
      res.status(500).json({ message: 'Не удалось добавить обязанность.' });
    }
  });

  app.put('/api/regulations/:id', requireAuth, requireRole('manager'), async (req, res) => {
    const id = pathId.safeParse(req.params.id);
    const input = updateInput.safeParse(req.body);
    if (!id.success || !input.success) {
      res.status(400).json({ message: 'Проверьте данные обязанности.' });
      return;
    }
    const { section, title, body, important, revision } = input.data;
    try {
      const { rows } = await personalDb.query(
        `UPDATE seller_regulations SET section = $1, title = $2, body = $3, important = $4, revision = revision + 1
         WHERE id = $5 AND revision = $6 RETURNING ${columns}`,
        [section, title, body, important, id.data, revision],
      );
      if (!rows.length) {
        res.status(409).json({ message: staleMessage });
        return;
      }
      res.json({ regulation: rows[0] });
    } catch (error) {
      console.error('Failed to update seller regulation:', error);
      res.status(500).json({ message: 'Не удалось сохранить обязанность.' });
    }
  });

  app.delete('/api/regulations/:id', requireAuth, requireRole('manager'), async (req, res) => {
    const id = pathId.safeParse(req.params.id);
    const revision = pathId.safeParse(req.query.revision);
    if (!id.success || !revision.success) {
      res.status(400).json({ message: 'Проверьте данные обязанности.' });
      return;
    }
    try {
      const { rows } = await personalDb.query(
        'DELETE FROM seller_regulations WHERE id = $1 AND revision = $2 RETURNING id', [id.data, revision.data],
      );
      if (!rows.length) {
        res.status(409).json({ message: staleMessage });
        return;
      }
      res.status(204).end();
    } catch (error) {
      console.error('Failed to delete seller regulation:', error);
      res.status(500).json({ message: 'Не удалось удалить обязанность.' });
    }
  });
};
