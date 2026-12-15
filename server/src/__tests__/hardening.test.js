import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from './helpers/request.js';
import { createApp, prisma } from '../index.js';

// Bodies are only read once the request is allowed to use them, and errors reach
// the client as a short JSON message, never as a stack trace.

describe('import body is read after sign-in', () => {
  let app;

  beforeEach(async () => {
    app = createApp();
    await prisma.systemConfig.deleteMany();
    await prisma.systemConfig.create({
      data: { companyName: 'Acme', adminName: 'Admin', adminPassword: 'not-a-real-hash', isSetup: true },
    });
  });

  afterEach(async () => {
    await prisma.systemConfig.deleteMany();
  });

  it('answers 401 to a malformed body without a token (the body is not parsed)', async () => {
    const res = await request(app)
      .post('/api/import')
      .set('Content-Type', 'application/json')
      .send('{"data": ');
    expect(res.status).toBe(401);
  });

  it('answers 401 to a body over the import limit without a token', async () => {
    const res = await request(app)
      .post('/api/import')
      .set('Content-Type', 'application/json')
      .send(`{"data":"${'x'.repeat(26 * 1024 * 1024)}"}`);
    expect(res.status).toBe(401);
  });

  it('does the same for case and trailing-slash variants of the path', async () => {
    for (const path of ['/api/IMPORT', '/api/import/']) {
      const res = await request(app)
        .post(path)
        .set('Content-Type', 'application/json')
        .send('{"data": ');
      expect(res.status, path).toBe(401);
    }
  });
});

describe('error responses', () => {
  let app;

  beforeEach(() => {
    app = createApp();
  });

  it('answers a malformed JSON body with a short JSON message and no stack', async () => {
    const res = await request(app)
      .post('/api/setup')
      .set('Content-Type', 'application/json')
      .send('{"companyName": ');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({ message: 'Invalid request body', code: 'BAD_REQUEST' });
    expect(res.text).not.toMatch(/SyntaxError|node_modules|\bat\s+\S+\s+\(/);
  });

  it('keeps the 413 status for a body over the limit, without details', async () => {
    const res = await request(app)
      .post('/api/setup')
      .set('Content-Type', 'application/json')
      .send(`{"companyName":"${'x'.repeat(2 * 1024 * 1024)}"}`);
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ message: 'Request body too large', code: 'PAYLOAD_TOO_LARGE' });
  });
});
