import { describe, it, expect, beforeEach } from 'vitest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from './helpers/request.js';
import { createApp, prisma } from '../index.js';
import { JWT_SECRET } from '../middleware/auth.js';
import { resetRateLimiter } from '../routes/auth.js';

// A session belongs to the admin password it was opened under: setting, changing or
// removing the password ends every earlier session.

async function configWith(password) {
  await prisma.systemConfig.deleteMany();
  await prisma.systemConfig.create({
    data: {
      id: 1, companyName: 'Acme', adminName: 'Owner', isSetup: true,
      adminPassword: password ? await bcrypt.hash(password, 10) : null,
    },
  });
}

async function login(app, password) {
  const res = await request(app).post('/api/auth/login').send(password ? { password } : {});
  expect(res.status).toBe(200);
  return res.body.token;
}

// A write that needs the admin: creating a category.
const write = (app, token) =>
  request(app).post('/api/categories').set('Authorization', `Bearer ${token}`).send({ nombre: 'QA', abrev: 'QA' });

describe('sessions end when the admin password changes', () => {
  let app;

  beforeEach(async () => {
    app = createApp();
    resetRateLimiter();
    await prisma.category.deleteMany();
  });

  it('a token from before a password change is refused, and verify says so', async () => {
    await configWith('first-password');
    const oldToken = await login(app, 'first-password');

    const change = await request(app)
      .put('/api/config')
      .set('Authorization', `Bearer ${oldToken}`)
      .send({ adminPassword: 'second-password', currentPassword: 'first-password' });
    expect(change.status).toBe(200);

    const res = await write(app, oldToken);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('SESSION_ENDED');

    const verify = await request(app).get('/api/auth/verify').set('Authorization', `Bearer ${oldToken}`);
    expect(verify.body.authenticated).toBe(false);
  });

  it('the admin who changed the password gets a new token that works', async () => {
    await configWith('first-password');
    const oldToken = await login(app, 'first-password');

    const change = await request(app)
      .put('/api/config')
      .set('Authorization', `Bearer ${oldToken}`)
      .send({ adminPassword: 'second-password', currentPassword: 'first-password' });

    expect(typeof change.body.token).toBe('string');
    expect((await write(app, change.body.token)).status).toBe(200);
  });

  it('a name-only change keeps the session and hands out no token', async () => {
    await configWith('first-password');
    const token = await login(app, 'first-password');

    const change = await request(app)
      .put('/api/config')
      .set('Authorization', `Bearer ${token}`)
      .send({ companyName: 'Acme 2' });

    expect(change.status).toBe(200);
    expect(change.body.token).toBeUndefined();
    expect((await write(app, token)).status).toBe(200);
  });

  it('a token from open access (no password) is refused once a password is set', async () => {
    await configWith(null);
    const openToken = await login(app);

    await prisma.systemConfig.update({ where: { id: 1 }, data: { adminPassword: await bcrypt.hash('now-set', 10) } });

    expect((await write(app, openToken)).status).toBe(401);
  });

  it('a token opened with the demo password does not survive setup with a new one', async () => {
    await configWith('demo-password');
    const demoToken = await login(app, 'demo-password');

    // Setup replaces the password (here directly, as POST /api/setup's upsert does).
    await prisma.systemConfig.update({ where: { id: 1 }, data: { adminPassword: await bcrypt.hash('real-password', 10) } });

    expect((await write(app, demoToken)).status).toBe(401);
  });

  it('refuses a token signed without the password stamp (issued by 1.6.0 and earlier)', async () => {
    await configWith('first-password');
    const legacy = jwt.sign({ role: 'admin', loginTime: new Date().toISOString() }, JWT_SECRET, { expiresIn: '24h' });

    expect((await write(app, legacy)).status).toBe(401);
  });

  it('logging in after a legacy plaintext password is upgraded yields a working token', async () => {
    await prisma.systemConfig.deleteMany();
    await prisma.systemConfig.create({
      data: { id: 1, companyName: 'Acme', adminName: 'Owner', isSetup: true, adminPassword: 'plain-legacy' },
    });

    const token = await login(app, 'plain-legacy');

    expect((await write(app, token)).status).toBe(200);
  });

  it('setup over the demo returns a token that works for the new password', async () => {
    await prisma.collaborator.deleteMany();
    await configWith('demo-password');
    await prisma.systemConfig.update({ where: { id: 1 }, data: { isSetup: false } });
    const demoToken = await login(app, 'demo-password');

    const setup = await request(app)
      .post('/api/setup')
      .set('Authorization', `Bearer ${demoToken}`)
      .send({ companyName: 'Acme', adminName: 'Owner', adminPassword: 'real-password' });
    expect(setup.status).toBe(200);

    expect((await write(app, demoToken)).status).toBe(401);
    expect(typeof setup.body.token).toBe('string');
    expect((await write(app, setup.body.token)).status).toBe(200);
  });
});
