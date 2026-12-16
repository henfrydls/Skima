import express from 'express';
import { readProfileSkills, isValidProfileSkills } from './profileSkills.js';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import { existsSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'fs';
import { resolve, join } from 'path';
import { prisma, ensureDatabase, getBackupSnapshotDir } from './db.js';
import { maybeCheckin, recordUse as checkinRecordUse, handleCheckinOn, isConfigured as checkinConfigured, getCheckinFields, handleCheckinOff, isDisabled as checkinDisabled, isOff as checkinIsOff, dataDir as checkinDataDir, getVersion as checkinVersion, noticeSeen as checkinNoticeSeen, markNoticeSeen as checkinMarkNoticeSeen } from './checkin.js';
import authRoutes, { checkRateLimit } from './routes/auth.js';
import evolutionRoutes from './routes/evolution.js';
import demoRoutes, { DEMO_ADMIN_PASSWORD } from './routes/demo.js';
import developmentRoutes from './routes/development.js';
import { authMiddleware, hasValidToken, issueToken } from './middleware/auth.js';
import { demoModeMiddleware } from './middleware/demo.js';
import { errorHandler, isImportPath } from './middleware/errors.js';
import { requireApiHeader, DESKTOP_ORIGINS } from './middleware/apiHeader.js';
import { hostCheck, hostNotice } from './middleware/hostCheck.js';
import { oneLine } from './oneLine.js';
import { listen, listenHost } from './listenHost.js';

// Re-export prisma for any routes that still import from index
export { prisma };

/**
 * A collaborator's current levels: the latest evaluation's rows, plus the current row
 * (which every evaluation updates) of each skill that evaluation lacks, such as one
 * saved partially by 1.5.x. Without an evaluation, the current rows alone (#153).
 */
function currentLevelRows(latestSessionRows, currentRows) {
  if (!latestSessionRows) return currentRows;
  const inSession = new Set(latestSessionRows.map((a) => a.skillId));
  return [...latestSessionRows, ...currentRows.filter((a) => !inSession.has(a.skillId))];
}

export function createApp() {
  const app = express();

  // Behind a reverse proxy (Cloudflare/Nginx in the hosted demo), trust the
  // first hop so req.ip is the real client and the login rate limiter buckets
  // correctly. Off by default so a directly-exposed instance can't spoof its
  // IP via X-Forwarded-For. Set TRUST_PROXY=1 (or a hop count) in the deploy.
  if (process.env.TRUST_PROXY) {
    const hops = Number(process.env.TRUST_PROXY);
    app.set('trust proxy', Number.isNaN(hops) ? process.env.TRUST_PROXY : hops);
  }

  // Security headers
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-XSS-Protection', '0');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Only the host names Skima is reached by (see middleware/hostCheck.js).
  app.use(hostCheck());

  // CORS: only origins that are Skima itself. ALLOWED_ORIGINS (comma-separated)
  // replaces the list for hosted deployments. Docker without it serves the client
  // from this same origin, which needs no CORS header. Otherwise (desktop, local
  // dev) the Tauri webview and the Vite dev server, which call the API cross-origin.
  // A browser origin outside the list receives no CORS header and is blocked.
  const allowedOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
    : process.env.DOCKER === 'true'
      ? []
      : DESKTOP_ORIGINS;
  app.use(
    cors({
      origin(origin, cb) {
        // No Origin header = same-origin or non-browser client (curl,
        // server-to-server) — always allowed.
        if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
        return cb(null, false);
      },
    })
  );
  // CORS alone does not stop another site from sending a simple request (a form
  // POST, or fetch with mode no-cors): the browser sends it and only hides the
  // answer. A custom header cannot be added to such a request without a preflight,
  // which only the origins above pass. So every state change, and the reads that
  // carry the whole database or the check-in ID, require it.
  app.use('/api', requireApiHeader);
  // Every body is capped at 1mb, except the import route's: it carries a whole
  // backup and reads its own body (up to 25mb) only after authMiddleware lets the
  // request through, so a large body is never parsed for an unauthorized caller.
  const json1mb = express.json({ limit: '1mb' });
  app.use((req, res, next) => (isImportPath(req.path) ? next() : json1mb(req, res, next)));
  app.use(cookieParser());

  // Demo mode: block destructive operations when DEMO_MODE=true
  app.use(demoModeMiddleware);

  // Auth routes (public)
  app.use('/api/auth', authRoutes);

  // Evolution routes (public - for dashboard)
  app.use('/api/skills/evolution', evolutionRoutes);

  // Demo seed routes (public - needed before login)
  app.use('/api/seed-demo', demoRoutes);

  // Development (IDP) routes
  app.use('/api', developmentRoutes);

  // ============================================================
  // SYSTEM CONFIG ROUTES (Public - needed before login)
  // ============================================================

  // The one definition of "demo mode", shared by GET /api/config and POST /api/setup:
  // the install holds demo people. People added during the demo are real rows
  // (esDemo is never taken from the client), so they do not end demo mode.
  async function demoState() {
    const [demoCount, realCount] = await Promise.all([
      prisma.collaborator.count({ where: { esDemo: true } }),
      prisma.collaborator.count({ where: { esDemo: false } }),
    ]);
    return { isDemo: demoCount > 0, hasRealPeople: realCount > 0 };
  }

  // GET /api/config - Check if system is set up
  app.get('/api/config', async (req, res) => {
    try {
      const config = await prisma.systemConfig.findFirst();

      const storeInstall = process.argv.includes('--store-install');

      if (!config) {
        return res.json({
          isSetup: false,
          isDemo: false,
          isOnlineDemo: process.env.DEMO_MODE === 'true',
          isStoreInstall: storeInstall,
          companyName: null,
          adminName: null,
          hasPassword: false
        });
      }

      const { isDemo } = await demoState();

      res.json({
        isSetup: config.isSetup,
        isDemo,
        isOnlineDemo: process.env.DEMO_MODE === 'true',
        isStoreInstall: storeInstall,
        companyName: config.companyName,
        adminName: config.adminName,
        hasPassword: !!config.adminPassword
      });
    } catch (error) {
      console.error('Error fetching config:', error);
      res.status(500).json({ error: 'Failed to fetch config' });
    }
  });

  // POST /api/setup - Initial system setup (or re-setup from demo mode)
  app.post('/api/setup', async (req, res) => {
    try {
      const { companyName, adminName, adminPassword } = req.body;

      if (!companyName || typeof companyName !== 'string' || companyName.trim().length === 0) {
        return res.status(400).json({ message: 'Company name is required' });
      }
      if (companyName.length > 200) {
        return res.status(400).json({ message: 'Company name must be under 200 characters' });
      }
      if (!adminName || typeof adminName !== 'string' || adminName.trim().length === 0) {
        return res.status(400).json({ message: 'Admin name is required' });
      }
      if (adminName.length > 200) {
        return res.status(400).json({ message: 'Admin name must be under 200 characters' });
      }

      // Check if already set up
      const existingConfig = await prisma.systemConfig.findFirst();
      const { isDemo: isInDemoMode, hasRealPeople } = await demoState();

      // Block re-setup only if already configured AND not in demo mode
      if (existingConfig?.isSetup && !isInDemoMode) {
        return res.status(400).json({
          error: 'System is already configured'
        });
      }

      // Replacing the demo wipes every table. The admin may always do it. Without a
      // token, only while the demo is all the install holds and its password is the
      // demo's own (public) one, as the demo invites.
      if (isInDemoMode && !(await hasValidToken(req))) {
        if (hasRealPeople) {
          return res.status(401).json({ message: 'Sign in to replace this data.', code: 'AUTH_REQUIRED' });
        }
        if (existingConfig?.adminPassword) {
          if (!checkRateLimit(req.ip || req.socket?.remoteAddress || 'unknown')) {
            return res.status(429).json({ message: 'Too many attempts. Try again in 15 minutes.', code: 'RATE_LIMITED' });
          }
          const isDemoPassword = await bcrypt.compare(DEMO_ADMIN_PASSWORD, existingConfig.adminPassword)
            .catch(() => false);
          if (!isDemoPassword) {
            return res.status(401).json({ message: 'Sign in to replace this data.', code: 'AUTH_REQUIRED' });
          }
        }
      }

      // Leaving the demo wipes ALL data: the demo and anything added while trying it
      if (isInDemoMode) {
        await prisma.$transaction([
          // New people development tables (must delete before collaborators/skills)
          prisma.developmentAction.deleteMany(),
          prisma.developmentGoal.deleteMany(),
          prisma.developmentPlan.deleteMany(),
          prisma.checkIn.deleteMany(),
          prisma.keyResult.deleteMany(),
          prisma.objective.deleteMany(),
          prisma.timePeriod.deleteMany(),
          prisma.reviewSkillRating.deleteMany(),
          prisma.review.deleteMany(),
          prisma.reviewCycle.deleteMany(),
          prisma.kPIEntry.deleteMany(),
          prisma.kPI.deleteMany(),
          prisma.checkInNote.deleteMany(),
          // Original tables
          prisma.assessment.deleteMany(),
          prisma.evaluationSession.deleteMany(),
          prisma.collaborator.deleteMany(),
          prisma.roleProfile.deleteMany(),
          prisma.snapshot.deleteMany(),
          prisma.skill.deleteMany(),
          prisma.category.deleteMany(),
          // A new workspace starts with no backup history from the old one (#167).
          prisma.backupLog.deleteMany(),
        ]);
      }

      // Hash password if provided
      const hashedPassword = adminPassword ? await bcrypt.hash(adminPassword, 10) : null;

      // Create or update config (upsert)
      const config = await prisma.systemConfig.upsert({
        where: { id: 1 },
        update: {
          companyName: companyName.trim(),
          adminName: adminName.trim(),
          adminPassword: hashedPassword,
          isSetup: true
        },
        create: {
          id: 1,
          companyName: companyName.trim(),
          adminName: adminName.trim(),
          adminPassword: hashedPassword,
          isSetup: true
        }
      });

      res.json({
        success: true,
        isSetup: config.isSetup,
        isDemo: false,
        companyName: config.companyName,
        adminName: config.adminName,
        hasPassword: !!config.adminPassword,
        // Setup replaces the password, which ends any demo session: sign the new admin
        // in right away instead of asking for the password they just chose.
        token: issueToken(config.adminPassword),
      });
    } catch (error) {
      console.error('Error setting up system:', error);
      res.status(500).json({ error: 'Failed to setup system' });
    }
  });

  // PUT /api/config - Update system configuration (for Settings)
  app.put('/api/config', authMiddleware, async (req, res) => {
    try {
      const { companyName, adminName, adminPassword, currentPassword } = req.body;

      const config = await prisma.systemConfig.findFirst();
      if (!config) {
        return res.status(404).json({ error: 'Config not found' });
      }

      // If changing password, verify current password first
      // Also require verification when removing password (empty string)
      if (config.adminPassword && adminPassword !== undefined) {
        if (!checkRateLimit(req.ip || req.socket?.remoteAddress || 'unknown')) {
          return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.', code: 'RATE_LIMITED' });
        }
        let currentValid = false;
        if (config.adminPassword.startsWith('$2a$') || config.adminPassword.startsWith('$2b$')) {
          currentValid = await bcrypt.compare(currentPassword || '', config.adminPassword);
        } else {
          currentValid = currentPassword === config.adminPassword;
        }
        // 403, not 401: the session is valid, only the current password is wrong.
        if (!currentValid) {
          return res.status(403).json({ error: 'Current password is incorrect' });
        }
      }

      const updateData = {};
      if (companyName) updateData.companyName = companyName.trim();
      if (adminName) updateData.adminName = adminName.trim();
      if (adminPassword !== undefined) {
        updateData.adminPassword = adminPassword ? await bcrypt.hash(adminPassword, 10) : null;
      }

      const updated = await prisma.systemConfig.update({
        where: { id: 1 },
        data: updateData
      });

      res.json({
        success: true,
        companyName: updated.companyName,
        adminName: updated.adminName,
        hasPassword: !!updated.adminPassword,
        // A password change ends every earlier session, this one included: hand the
        // admin who made it a fresh token so they stay signed in.
        ...(adminPassword !== undefined && { token: issueToken(updated.adminPassword) }),
      });
    } catch (error) {
      console.error('Error updating config:', error);
      res.status(500).json({ error: 'Failed to update config' });
    }
  });

  // GET /api/checkin-status - CI smoke test: is a CHECKIN_URL baked into this build?
  app.get('/api/checkin-status', (req, res) => {
    res.json({
      configured: checkinConfigured(),
      disabled: checkinDisabled(),
      off: checkinIsOff(checkinDataDir()),
      noticeSeen: checkinNoticeSeen(checkinDataDir()),
      version: checkinVersion(),
    });
  });

  // GET /api/checkin-fields - What this build would send (for "What gets sent?" in About)
  app.get('/api/checkin-fields', authMiddleware, (req, res) => {
    const fields = getCheckinFields();
    if (!fields) return res.json({ available: false });
    res.json({ available: true, fields });
  });

  // POST /api/checkin-off - Turn off the check-in: delete ID, send goodbye
  app.post('/api/checkin-off', authMiddleware, async (req, res) => {
    const result = await handleCheckinOff();
    res.json(result);
  });

  // POST /api/use - The interface reports that someone is using Skima. The only thing that
  // sends the daily check-in: a server that runs with nobody using it, or a monitor
  // polling other endpoints, never counts. Public: a viewer without a session is a use too.
  // Answers at once; the send (first report of the day only) runs after.
  app.post('/api/use', (req, res) => {
    res.status(204).end();
    checkinRecordUse().catch(() => {});
  });

  // POST /api/checkin-on - Turn it back on. Nothing is sent now; the next use sends.
  app.post('/api/checkin-on', authMiddleware, (req, res) => {
    res.json({ off: handleCheckinOn().off });
  });

  // POST /api/checkin-notice-seen - The one-time notice was shown to this installation.
  app.post('/api/checkin-notice-seen', authMiddleware, (req, res) => {
    checkinMarkNoticeSeen(checkinDataDir());
    res.json({ noticeSeen: true });
  });

  // ============================================================
  // API ROUTES
  // ============================================================

  // GET /api/data - Aggregated data for Dashboard (backwards compatible)
  app.get('/api/data', async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      
      // Fetch independent data in parallel
      const [categories, skills, roleProfilesRaw] = await Promise.all([
        prisma.category.findMany({ where: { isActive: true }, orderBy: { orden: 'asc' } }),
        prisma.skill.findMany({ where: { isActive: true }, orderBy: { id: 'asc' } }),
        prisma.roleProfile.findMany(),
      ]);

      const activeSkillIds = new Set(skills.map(s => s.id));
      const roleProfiles = {};
      roleProfilesRaw.forEach(p => {
        roleProfiles[p.rol] = readProfileSkills(p.skills);
      });

      // Pre-compute lookup maps to avoid N+1 deep includes
      const skillsById = {};
      skills.forEach(s => { skillsById[s.id] = s; });
      const categoriesById = {};
      categories.forEach(c => { categoriesById[c.id] = c; });

      const collaboratorsRaw = await prisma.collaborator.findMany({
        where: { isActive: true },
        include: {
          assessments: {
            // Current assessments: not archived and not part of an evaluation session
            where: { snapshotId: null, evaluationSessionId: null }
          },
          // Include evaluation history for sparklines and comparison
          evaluationSessions: {
            orderBy: { evaluatedAt: 'desc' },
            take: 5, // Last 5 sessions for sparkline (use last 3)
            include: {
              assessments: true // Flat — join skill/category from maps
            }
          }
        }
      });
      
      // Transform to match frontend expected format
      const collaborators = collaboratorsRaw.map(col => {
        const skillsMap = {};
        let totalNivel = 0;
        let evalCount = 0;
        
        // Get role profile for this collaborator
        const profile = roleProfiles[col.rol] || {};
        
        // Determine active assessments source: Prefer latest session, fallback to current table
        const latestSession = col.evaluationSessions && col.evaluationSessions.length > 0 
          ? col.evaluationSessions[0] 
          : null;
        
        // A skill missing from the latest session (one saved partially by 1.5.x, say)
        // keeps its last known level: the current row, which every evaluation updates
        // (#153).
        const sourceAssessments = currentLevelRows(latestSession?.assessments, col.assessments);
        
        sourceAssessments.forEach(a => {
          // Only process ACTIVE skills
          if (!activeSkillIds.has(a.skillId)) return;

          skillsMap[a.skillId] = {
            nivel: a.nivel,
            criticidad: profile[String(a.skillId)] || 'N', // Use CURRENT role criticality
            frecuencia: a.frecuencia
          };
          
          // Calculate average based on nivel (1-5 scale)
          // STRICT RULE: Only count skills required for the role (C, I, D). Ignore N/A.
          const skillCriticidad = profile[String(a.skillId)] || 'N'; 
          
          if (skillCriticidad !== 'N' && a.nivel && a.nivel > 0) {
            totalNivel += a.nivel;
            evalCount++;
          }
        });
        
        const promedio = evalCount > 0 ? totalNivel / evalCount : 0;
        
        return {
          id: col.id,
          nombre: col.nombre,
          rol: col.rol,
          esDemo: col.esDemo,
          skills: skillsMap,
          promedio: Math.round(promedio * 10) / 10, // Round to 1 decimal
          lastEvaluated: latestSession ? latestSession.evaluatedAt : col.lastEvaluated,
          // Include evaluation history for sparklines and comparison
          evaluationSessions: col.evaluationSessions.map(session => ({
            id: session.id,
            evaluatedAt: session.evaluatedAt,
            collaboratorRol: session.collaboratorRol,
            assessments: session.assessments.map(a => {
              const skill = skillsById[a.skillId];
              return {
                skillId: a.skillId,
                skillNombre: skill?.nombre || 'Unknown',
                nivel: a.nivel,
                criticidad: a.criticidad,
                categoriaId: skill?.categoriaId,
                categoriaNombre: categoriesById[skill?.categoriaId]?.nombre || 'Unknown'
              };
            })
          }))
        };
      });

      // Check if there are any demo collaborators
      const hasDemo = collaborators.some(c => c.esDemo);

      res.json({
        categories: categories.map(c => ({
          id: c.id,
          nombre: c.nombre,
          abrev: c.abrev,
          skillCount: skills.filter(s => s.categoriaId === c.id).length
        })),
        skills: skills.map(s => ({
          id: s.id,
          categoria: s.categoriaId,
          nombre: s.nombre
        })),
        collaborators,
        roleProfiles,
        allowResetFromDemo: hasDemo
      });
    } catch (error) {
      console.error('[API] GET /api/data failed:', error);
      res.status(500).json({ message: 'Error reading data' });
    }
  });

  // POST /api/collaborators - Add new collaborator
  app.post('/api/collaborators', authMiddleware, async (req, res) => {
    try {
      // esDemo is never taken from the client: only seeding the demo sets it.
      const { nombre, rol, skills, email } = req.body;

      if (email !== undefined && email !== null && (typeof email !== 'string' || email.length > 254)) {
        return res.status(400).json({ message: 'Email must be text under 254 characters' });
      }
      if (!nombre || typeof nombre !== 'string' || nombre.trim().length === 0) {
        return res.status(400).json({ message: 'Collaborator name is required' });
      }
      if (nombre.length > 200) {
        return res.status(400).json({ message: 'Name must be under 200 characters' });
      }
      if (!rol) {
        return res.status(400).json({ message: 'Name and role are required' });
      }

      const collaborator = await prisma.collaborator.create({
        data: {
          nombre,
          rol,
          // The email typed in "New Collaborator" was dropped (#163).
          ...(typeof email === 'string' && email.trim() && { email: email.trim() })
        }
      });

      // Create assessments for each skill
      if (skills && typeof skills === 'object') {
        const assessmentData = Object.entries(skills).map(([skillId, data]) => ({
          collaboratorId: collaborator.id,
          skillId: parseInt(skillId),
          nivel: parseFloat(data.nivel) || 0,
          criticidad: data.criticidad || 'N',
          frecuencia: data.frecuencia || 'N',
          snapshotId: null
        }));

        await prisma.assessment.createMany({
          data: assessmentData
        });
      }

      // Return in expected format
      res.json({
        id: collaborator.id,
        nombre: collaborator.nombre,
        rol: collaborator.rol,
        email: collaborator.email,
        esDemo: collaborator.esDemo,
        skills: skills || {}
      });
    } catch (error) {
      console.error('[API] POST /api/collaborators failed:', error);
      res.status(500).json({ message: 'Error saving collaborator' });
    }
  });

  // POST /api/reset-demo - Remove demo data
  app.post('/api/reset-demo', authMiddleware, async (req, res) => {
    try {
      const demoCollaborators = await prisma.collaborator.findMany({
        where: { esDemo: true }
      });

      if (demoCollaborators.length === 0) {
        return res.status(409).json({ message: 'No demo data to delete.' });
      }

      const demoIds = demoCollaborators.map(c => c.id);

      // Everything that points at a demo collaborator without a cascade goes first,
      // in one transaction so a failure leaves the demo whole (#165). Goals and
      // actions cascade from plans; objectives, reviews and notes from collaborators.
      const mine = { collaboratorId: { in: demoIds } };
      await prisma.$transaction([
        prisma.developmentPlan.deleteMany({ where: mine }),
        prisma.assessment.deleteMany({ where: mine }),
        prisma.evaluationSession.deleteMany({ where: mine }),
        prisma.kPI.deleteMany({ where: mine }),
        // A KPI of someone else linked to a demo objective keeps going, unlinked.
        prisma.kPI.updateMany({ where: { objective: mine }, data: { objectiveId: null } }),
        prisma.collaborator.deleteMany({ where: { id: { in: demoIds } } }),
      ]);

      res.json({
        collaborators: [],
        allowResetFromDemo: false
      });
    } catch (error) {
      console.error('[API] POST /api/reset-demo failed:', error);
      res.status(500).json({ message: 'Error resetting demo data' });
    }
  });

  // GET /api/categories - List categories (optionally include archived)
  app.get('/api/categories', async (req, res) => {
    try {
      const includeArchived = req.query.includeArchived === 'true';
      
      const categories = await prisma.category.findMany({
        where: includeArchived ? {} : { isActive: true },
        include: { 
          _count: { 
            select: { 
              skills: { where: { isActive: true } }  // Count only active skills
            } 
          } 
        },
        orderBy: { orden: 'asc' }
      });
      res.json(categories.map(c => ({
        ...c,
        skillCount: c._count.skills
      })));
    } catch (error) {
      console.error('[API] GET /api/categories failed:', error);
      res.status(500).json({ message: 'Error fetching categories' });
    }
  });



  // GET /api/skills - List skills (optionally include archived)
  app.get('/api/skills', async (req, res) => {
    try {
      const includeArchived = req.query.includeArchived === 'true';
      
      const skills = await prisma.skill.findMany({
        where: includeArchived ? {} : { isActive: true }
      });
      res.json(skills);
    } catch (error) {
      console.error('[API] GET /api/skills failed:', error);
      res.status(500).json({ message: 'Error fetching skills' });
    }
  });

  // GET /api/collaborators - List all collaborators
  app.get('/api/collaborators', async (req, res) => {
    try {
      const includeArchived = req.query.includeArchived === 'true';
      const collaborators = await prisma.collaborator.findMany({
        where: includeArchived ? {} : { isActive: true }
      });
      res.json(collaborators);
    } catch (error) {
      console.error('[API] GET /api/collaborators failed:', error);
      res.status(500).json({ message: 'Error fetching collaborators' });
    }
  });

  // ============================================================
  // PROTECTED CRUD ROUTES (Require Auth)
  // ============================================================

  // POST /api/reset-database - Wipe all data and return to setup
  app.post('/api/reset-database', authMiddleware, async (req, res) => {
    try {
      // All or nothing, children before parents. The backup history goes too: the
      // fresh workspace must not list exports and restores of the old one (#167).
      await prisma.$transaction([
        prisma.developmentAction.deleteMany(),
        prisma.developmentGoal.deleteMany(),
        prisma.developmentPlan.deleteMany(),
        prisma.checkIn.deleteMany(),
        prisma.keyResult.deleteMany(),
        prisma.objective.deleteMany(),
        prisma.timePeriod.deleteMany(),
        prisma.reviewSkillRating.deleteMany(),
        prisma.review.deleteMany(),
        prisma.reviewCycle.deleteMany(),
        prisma.kPIEntry.deleteMany(),
        prisma.kPI.deleteMany(),
        prisma.checkInNote.deleteMany(),
        prisma.assessment.deleteMany(),
        prisma.evaluationSession.deleteMany(),
        prisma.collaborator.deleteMany(),
        prisma.roleProfile.deleteMany(),
        prisma.snapshot.deleteMany(),
        prisma.skill.deleteMany(),
        prisma.category.deleteMany(),
        prisma.backupLog.deleteMany(),
        prisma.systemConfig.deleteMany(),
      ]);

      res.json({ success: true });
    } catch (error) {
      console.error('[API] POST /api/reset-database failed:', error);
      res.status(500).json({ message: 'Error resetting database' });
    }
  });

  // POST /api/categories - Create category
  app.post('/api/categories', authMiddleware, async (req, res) => {
    try {
      const { nombre, abrev } = req.body;
      if (!nombre || !abrev) {
        return res.status(400).json({ message: 'Name and abbreviation are required' });
      }
      
      // Get max order to append to end
      const maxOrder = await prisma.category.aggregate({
        _max: { orden: true }
      });
      const nextOrder = (maxOrder._max.orden || 0) + 1;

      const category = await prisma.category.create({
        data: { nombre, abrev, orden: nextOrder }
      });
      res.json(category);
    } catch (error) {
      console.error('[API] POST /api/categories failed:', error);
      res.status(500).json({ message: 'Error creating category' });
    }
  });

  // PUT /api/categories/reorder - Reorder categories
  // MUST be defined before /:id route
  app.put('/api/categories/reorder', authMiddleware, async (req, res) => {
    try {
      const { order } = req.body; // Array of IDs in new order
      
      if (!Array.isArray(order)) {
        return res.status(400).json({ message: 'Invalid order data' });
      }

      // Transactional update for safety
      await prisma.$transaction(
        order.map((id, index) => 
          prisma.category.update({
            where: { id: parseInt(id) },
            data: { orden: index }
          })
        )
      );
      
      res.json({ success: true });
    } catch (error) {
      console.error('[API] PUT /api/categories/reorder failed:', error);
      res.status(500).json({ message: 'Error reordering categories' });
    }
  });

  // PUT /api/categories/:id - Update category
  app.put('/api/categories/:id', authMiddleware, async (req, res) => {
    try {
      const { id } = req.params;
      const { nombre, abrev } = req.body;
      const category = await prisma.category.update({
        where: { id: parseInt(id) },
        data: { nombre, abrev }
      });
      res.json(category);
    } catch (error) {
      console.error('[API] PUT /api/categories failed:', error);
      res.status(500).json({ message: 'Error updating category' });
    }
  });

  // DELETE /api/categories/:id - Soft delete category (and its skills)
  app.delete('/api/categories/:id', authMiddleware, async (req, res) => {
    try {
      const { id } = req.params;
      const categoryId = parseInt(id);
      
      // Soft delete: set isActive=false for category and related skills
      await prisma.$transaction([
        prisma.skill.updateMany({ 
          where: { categoriaId: categoryId },
          data: { isActive: false }
        }),
        prisma.category.update({ 
          where: { id: categoryId },
          data: { isActive: false }
        })
      ]);
      
      res.json({ success: true, message: 'Category archived successfully' });
    } catch (error) {
      console.error('[API] DELETE /api/categories failed:', error);
      res.status(500).json({ message: 'Error archiving category' });
    }
  });

  // PUT /api/categories/:id/restore - Restore archived category (and its skills)
  app.put('/api/categories/:id/restore', authMiddleware, async (req, res) => {
    try {
      const { id } = req.params;
      const categoryId = parseInt(id);
      
      // Restore: set isActive=true for category and related skills
      await prisma.$transaction([
        prisma.skill.updateMany({ 
          where: { categoriaId: categoryId },
          data: { isActive: true }
        }),
        prisma.category.update({ 
          where: { id: categoryId },
          data: { isActive: true }
        })
      ]);
      
      res.json({ success: true, message: 'Category restored successfully' });
    } catch (error) {
      console.error('[API] PUT /api/categories/:id/restore failed:', error);
      res.status(500).json({ message: 'Error restoring category' });
    }
  });

  // DELETE /api/collaborators/:id - Soft Delete collaborator
  app.delete('/api/collaborators/:id', authMiddleware, async (req, res) => {
    try {
      const { id } = req.params;
      
      // Soft Delete: just set isActive = false
      await prisma.collaborator.update({
        where: { id: parseInt(id) },
        data: { isActive: false }
      });
      
      res.json({ message: 'Collaborator archived' });
    } catch (error) {
      console.error('[API] DELETE /api/collaborators/:id failed:', error);
      res.status(500).json({ message: 'Error archiving collaborator' });
    }
  });

  // PUT /api/collaborators/:id/restore - Restore collaborator
  app.put('/api/collaborators/:id/restore', authMiddleware, async (req, res) => {
    try {
      const { id } = req.params;
      
      await prisma.collaborator.update({
        where: { id: parseInt(id) },
        data: { isActive: true }
      });
      
      res.json({ message: 'Collaborator restored' });
    } catch (error) {
      console.error('[API] PUT /api/collaborators/:id/restore failed:', error);
      res.status(500).json({ message: 'Error restoring collaborator' });
    }
  });

  // POST /api/skills - Create skill
  app.post('/api/skills', authMiddleware, async (req, res) => {
    try {
      const { nombre, categoriaId } = req.body;
      if (!nombre || !categoriaId) {
        return res.status(400).json({ message: 'Name and category are required' });
      }
      const skill = await prisma.skill.create({
        data: { nombre, categoriaId: parseInt(categoriaId) }
      });
      res.json(skill);
    } catch (error) {
      console.error('[API] POST /api/skills failed:', error);
      res.status(500).json({ message: 'Error creating skill' });
    }
  });

  // PUT /api/skills/:id - Update skill
  app.put('/api/skills/:id', authMiddleware, async (req, res) => {
    try {
      const { id } = req.params;
      const { nombre, categoriaId } = req.body;
      const skill = await prisma.skill.update({
        where: { id: parseInt(id) },
        data: { nombre, categoriaId: categoriaId ? parseInt(categoriaId) : undefined }
      });
      res.json(skill);
    } catch (error) {
      console.error('[API] PUT /api/skills failed:', error);
      res.status(500).json({ message: 'Error updating skill' });
    }
  });

  // DELETE /api/skills/:id - Delete skill
  app.delete('/api/skills/:id', authMiddleware, async (req, res) => {
    try {
      const skillId = parseInt(req.params.id);

      await prisma.$transaction(async (tx) => {
        // Delete ALL assessments (current + historical)
        await tx.assessment.deleteMany({ where: { skillId } });

        // Clean up role profiles that reference this skill
        const profiles = await tx.roleProfile.findMany();
        for (const profile of profiles) {
          const skills = readProfileSkills(profile.skills);
          if (skills[String(skillId)]) {
            delete skills[String(skillId)];
            await tx.roleProfile.update({
              where: { id: profile.id },
              data: { skills: JSON.stringify(skills) }
            });
          }
        }

        // Now safe to delete skill
        await tx.skill.delete({ where: { id: skillId } });
      });

      res.json({ success: true });
    } catch (error) {
      console.error('[API] DELETE /api/skills failed:', error);
      res.status(500).json({ message: 'Error deleting skill' });
    }
  });

  // ============================================================
  // DATA PORTABILITY ROUTES
  // ============================================================

  // All backup-able models in restore order (parents -> children). Export dumps
  // each; import restores in this order and wipes in reverse. SystemConfig is
  // intentionally excluded — it holds the admin password hash and install-local
  // config, which must never travel in a portable backup.
  const BACKUP_MODELS = [
    { key: 'categories', model: 'category' },
    { key: 'collaborators', model: 'collaborator' },
    { key: 'snapshots', model: 'snapshot' },
    { key: 'roleProfiles', model: 'roleProfile' },
    { key: 'timePeriods', model: 'timePeriod' },
    { key: 'reviewCycles', model: 'reviewCycle' },
    { key: 'skills', model: 'skill' },
    { key: 'evaluationSessions', model: 'evaluationSession' },
    { key: 'developmentPlans', model: 'developmentPlan' },
    { key: 'objectives', model: 'objective' },
    { key: 'checkInNotes', model: 'checkInNote' },
    { key: 'assessments', model: 'assessment' },
    { key: 'developmentGoals', model: 'developmentGoal' },
    { key: 'keyResults', model: 'keyResult' },
    { key: 'reviews', model: 'review' },
    { key: 'kpis', model: 'kPI' },
    { key: 'developmentActions', model: 'developmentAction' },
    { key: 'checkIns', model: 'checkIn' },
    { key: 'reviewSkillRatings', model: 'reviewSkillRating' },
    { key: 'kpiEntries', model: 'kPIEntry' },
  ];

  // A collection of an imported file that the database refused. Nothing is kept:
  // the restore transaction rolls back.
  class ImportCollectionError extends Error {
    constructor(collection, cause) {
      const reasons = {
        P2002: 'two records share an id or a value that must be unique',
        P2003: 'a record refers to another one that is not in the file',
      };
      const reason = reasons[cause?.code]
        || (cause?.name === 'PrismaClientValidationError' ? 'a record has a missing field or a field of the wrong type' : 'a record could not be saved');
      super(`Could not import ${collection}: ${reason}.`);
      this.collection = collection;
      this.cause = cause;
    }
  }

  // How many pre-restore snapshots to retain on disk (oldest pruned first).
  const SNAPSHOT_RETENTION = 10;

  // Fields safe to expose in the activity feed. snapshotFile is a server-side
  // filesystem path and is deliberately omitted.
  const BACKUP_LOG_FIELDS = {
    id: true, type: true, status: true, recordCount: true, recordsDeleted: true,
    fileName: true, sourceExportDate: true, sourceVersion: true, createdAt: true,
  };

  // GET /api/export - Full JSON dump of all data (excludes SystemConfig)
  app.get('/api/export', authMiddleware, async (req, res) => {
    try {
      const data = {};
      let recordCount = 0;
      for (const { key, model } of BACKUP_MODELS) {
        data[key] = await prisma[model].findMany();
        recordCount += data[key].length;
      }
      // Record the export in the install-local history. Skipped in the online
      // demo so the "read-only" guarantee holds (this is the one GET that would
      // otherwise write). A logging failure must never break the export itself.
      // ?record=later: the desktop writes the file itself after this returns, so
      // it records the outcome through POST /api/backup-log/export instead; a
      // success recorded here would stand even if that write then failed.
      if (process.env.DEMO_MODE !== 'true' && req.query.record !== 'later') {
        try {
          await prisma.backupLog.create({
            data: { type: 'export', status: 'success', recordCount, actor: req.user?.role || null },
          });
        } catch (logErr) {
          console.error('[API] export log failed (non-fatal):', logErr.message);
        }
      }
      res.json({ exportDate: new Date().toISOString(), version: '2.0', data });
    } catch (error) {
      console.error('[API] GET /api/export failed:', error);
      res.status(500).json({ message: 'Error exporting data' });
    }
  });

  // POST /api/import - Wipe and replace, atomically (Protected).
  // Restores every collection present in the payload. A legacy v1.0 backup (only
  // categories/skills/collaborators/assessments/snapshots) imports cleanly — the
  // newer collections are simply absent and skipped.
  app.post('/api/import', authMiddleware, express.json({ limit: '25mb' }), async (req, res) => {
    const { data, fileName, sourceExportDate, sourceVersion } = req.body;
    // Provenance comes from an uploaded (possibly hand-edited or third-party)
    // file, so sanitize it: cap the strings, and coerce a bad date to null
    // instead of letting `new Date('garbage')` abort an otherwise-valid restore.
    const safeFileName = typeof fileName === 'string' ? fileName.slice(0, 255) : null;
    const safeVersion = typeof sourceVersion === 'string' ? sourceVersion.slice(0, 32) : null;
    const parsedExportDate = sourceExportDate ? new Date(sourceExportDate) : null;
    const safeExportDate = parsedExportDate && !Number.isNaN(parsedExportDate.getTime()) ? parsedExportDate : null;
    let snapshotFile = null;
    try {
      if (!data || !Array.isArray(data.categories) || !Array.isArray(data.skills)) {
        return res.status(400).json({ message: 'Invalid data format' });
      }
      // A malformed collection must never trigger the destructive wipe: reject
      // before touching the DB if any provided collection isn't an array.
      for (const { key } of BACKUP_MODELS) {
        if (data[key] !== undefined && !Array.isArray(data[key])) {
          return res.status(400).json({ message: `Invalid data format: ${key} must be an array` });
        }
        const bad = (data[key] || []).findIndex((row) => !row || typeof row !== 'object' || Array.isArray(row));
        if (bad !== -1) {
          return res.status(400).json({ message: `Invalid data format: ${key}[${bad}] is not a record` });
        }
      }
      // A role profile whose skills are not a JSON object would break every page
      // that reads profiles after the restore (#168).
      const badProfile = (data.roleProfiles || []).findIndex((p) => !isValidProfileSkills(p.skills));
      if (badProfile !== -1) {
        const name = data.roleProfiles[badProfile].rol;
        return res.status(400).json({
          message: `Invalid data format: roleProfiles[${badProfile}]${typeof name === 'string' ? ` ("${name.slice(0, 80)}")` : ''} has skills that are not valid JSON`,
        });
      }

      // Pre-restore safety snapshot: dump the CURRENT state to a file before the
      // wipe, so an accidental restore is recoverable. Best-effort — a snapshot
      // failure must not block the user's explicit restore.
      try {
        const snapshot = {};
        for (const { key, model } of BACKUP_MODELS) {
          snapshot[key] = await prisma[model].findMany();
        }
        const dir = getBackupSnapshotDir();
        mkdirSync(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        snapshotFile = join(dir, `pre-restore-${stamp}.json`);
        writeFileSync(snapshotFile, JSON.stringify({ exportDate: new Date().toISOString(), version: '2.0', data: snapshot }));
        // Keep only the most recent snapshots so recovery dumps don't grow
        // unbounded. ISO-timestamp names sort chronologically, so the oldest
        // are at the front. Pruning is best-effort and never blocks the restore.
        const dumps = readdirSync(dir).filter((f) => f.startsWith('pre-restore-') && f.endsWith('.json')).sort();
        for (const old of dumps.slice(0, -SNAPSHOT_RETENTION)) {
          try { unlinkSync(join(dir, old)); } catch { /* ignore */ }
        }
      } catch (snapErr) {
        console.error('[API] pre-restore snapshot failed (proceeding):', snapErr.message);
        snapshotFile = null;
      }

      let recordsDeleted = 0;
      let recordsInserted = 0;
      await prisma.$transaction(async (tx) => {
        // Wipe leaves -> roots so foreign keys never block a delete.
        for (const { model } of [...BACKUP_MODELS].reverse()) {
          const { count } = await tx[model].deleteMany();
          recordsDeleted += count;
        }
        // Restore roots -> leaves. Rows carry their original ids so relations
        // (including string-UUID PKs and the FKs that point at them) survive.
        // Prisma coerces ISO date strings on createMany; nulls stay null.
        for (const { key, model } of BACKUP_MODELS) {
          const rows = data[key];
          if (Array.isArray(rows) && rows.length > 0) {
            try {
              const { count } = await tx[model].createMany({ data: rows });
              recordsInserted += count;
            } catch (err) {
              throw new ImportCollectionError(key, err);
            }
          }
        }
        // Log the restore as the LAST statement in the transaction. BackupLog is
        // outside BACKUP_MODELS, so the wipe above never touches it — the row
        // commits atomically with the restore (a rolled-back import writes none).
        await tx.backupLog.create({
          data: {
            type: 'restore',
            status: 'success',
            recordCount: recordsInserted,
            recordsDeleted,
            fileName: safeFileName,
            sourceExportDate: safeExportDate,
            sourceVersion: safeVersion,
            snapshotFile,
            actor: req.user?.role || null,
          },
        });
      }, { timeout: 30000 });

      res.json({ success: true, message: 'Data imported successfully', recordsDeleted, recordsInserted });
    } catch (error) {
      console.error('[API] POST /api/import failed:', error);
      // Record the failed restore outside the rolled-back transaction.
      try {
        await prisma.backupLog.create({
          data: { type: 'restore', status: 'failed', fileName: safeFileName, snapshotFile, actor: req.user?.role || null },
        });
      } catch (logErr) {
        console.error('[API] restore failure log failed:', logErr.message);
      }
      // A record the file got wrong is the file's problem: say which collection.
      if (error instanceof ImportCollectionError) {
        return res.status(400).json({ message: error.message, collection: error.collection });
      }
      res.status(500).json({ message: 'Error importing data' });
    }
  });

  // POST /api/backup-log/export - the outcome of a desktop export, recorded once
  // the file is written (or failed to be). Pairs with GET /api/export?record=later.
  app.post('/api/backup-log/export', authMiddleware, async (req, res) => {
    const { status, recordCount } = req.body || {};
    if (status !== 'success' && status !== 'failed') {
      return res.status(400).json({ message: "status must be 'success' or 'failed'" });
    }
    try {
      await prisma.backupLog.create({
        data: {
          type: 'export',
          status,
          recordCount: Number.isInteger(recordCount) && recordCount >= 0 ? recordCount : null,
          actor: req.user?.role || null,
        },
      });
      res.status(201).json({ recorded: true });
    } catch (error) {
      console.error('[API] POST /api/backup-log/export failed:', error);
      res.status(500).json({ message: 'Error recording the export' });
    }
  });

  // GET /api/backup-log - install-local history of exports & restores.
  // Returns the 20 most recent events plus the single most-recent successful
  // export tracked independently, so the "last backup" status stays accurate
  // even when recent restores have pushed the last export out of the window.
  app.get('/api/backup-log', authMiddleware, async (req, res) => {
    try {
      const [entries, lastExport] = await Promise.all([
        prisma.backupLog.findMany({ orderBy: { createdAt: 'desc' }, take: 20, select: BACKUP_LOG_FIELDS }),
        prisma.backupLog.findFirst({
          where: { type: 'export', status: 'success' },
          orderBy: { createdAt: 'desc' },
          select: BACKUP_LOG_FIELDS,
        }),
      ]);
      res.json({ lastExport, entries });
    } catch (error) {
      console.error('[API] GET /api/backup-log failed:', error);
      res.status(500).json({ message: 'Error fetching backup log' });
    }
  });

  // ============================================================
  // ROLE PROFILES ENDPOINTS
  // ============================================================

  // GET /api/role-profiles - List all role profiles
  app.get('/api/role-profiles', async (req, res) => {
    try {
      const profiles = await prisma.roleProfile.findMany();
      // Transform to { "UX Designer": { "1": "C", ... }, ... }
      const result = {};
      profiles.forEach(p => {
        result[p.rol] = readProfileSkills(p.skills);
      });
      res.json(result);
    } catch (error) {
      console.error('[API] GET /api/role-profiles failed:', error);
      res.status(500).json({ message: 'Error fetching role profiles' });
    }
  });

  // GET /api/role-profiles/:rol - Get single role profile
  app.get('/api/role-profiles/:rol', async (req, res) => {
    try {
      const { rol } = req.params;
      const profile = await prisma.roleProfile.findUnique({ where: { rol } });
      if (!profile) {
        return res.status(404).json({ message: 'Profile not found' });
      }
      res.json(readProfileSkills(profile.skills));
    } catch (error) {
      console.error('[API] GET /api/role-profiles/:rol failed:', error);
      res.status(500).json({ message: 'Error fetching role profile' });
    }
  });

  // PUT /api/role-profiles/:rol - Create or update role profile
  app.put('/api/role-profiles/:rol', authMiddleware, async (req, res) => {
    try {
      const { rol } = req.params;
      const skills = req.body; // { "1": "C", "2": "I" }

      // Validate criticidad values
      const validCriticidades = ['C', 'I', 'D', 'N'];
      for (const [, value] of Object.entries(skills)) {
        if (!validCriticidades.includes(value)) {
          return res.status(400).json({ message: `Invalid criticality: ${value}. Must be C, I, D, or N` });
        }
      }

      const profile = await prisma.roleProfile.upsert({
        where: { rol },
        update: { skills: JSON.stringify(skills) },
        create: { rol, skills: JSON.stringify(skills) }
      });

      res.json({
        id: profile.id,
        rol: profile.rol,
        skills: readProfileSkills(profile.skills)
      });
    } catch (error) {
      console.error('[API] PUT /api/role-profiles/:rol failed:', error);
      res.status(500).json({ message: 'Error saving role profile' });
    }
  });

  // PUT /api/role-profiles/:rol/rename - Rename role profile
  app.put('/api/role-profiles/:rol/rename', authMiddleware, async (req, res) => {
    try {
      const { rol } = req.params; // Old role name
      const { newName } = req.body; // New role name

      if (!newName || !newName.trim()) {
        return res.status(400).json({ message: 'New name is required' });
      }

      const trimmedNewName = newName.trim();

      // Check if old profile exists
      const existingProfile = await prisma.roleProfile.findUnique({ where: { rol } });
      if (!existingProfile) {
        return res.status(404).json({ message: 'Profile not found' });
      }

      // Check if new name already exists (unless it's the same)
      if (trimmedNewName !== rol) {
        const conflictProfile = await prisma.roleProfile.findUnique({ where: { rol: trimmedNewName } });
        if (conflictProfile) {
          return res.status(400).json({ message: 'A profile with that name already exists' });
        }
      }

      // Transaction: Update profile + all collaborators using this role + evaluation sessions + development plans
      await prisma.$transaction([
        // 1. Update the role profile name
        prisma.roleProfile.update({
          where: { rol },
          data: { rol: trimmedNewName }
        }),
        // 2. Update all collaborators that have this role
        prisma.collaborator.updateMany({
          where: { rol: rol },
          data: { rol: trimmedNewName }
        }),
        // 3. Update evaluation session snapshots that reference this role
        prisma.evaluationSession.updateMany({
          where: { collaboratorRol: rol },
          data: { collaboratorRol: trimmedNewName }
        }),
        // 4. Update development plans that target this role
        prisma.developmentPlan.updateMany({
          where: { targetRole: rol },
          data: { targetRole: trimmedNewName }
        })
      ]);

      res.json({ success: true, oldName: rol, newName: trimmedNewName });
    } catch (error) {
      console.error('[API] PUT /api/role-profiles/:rol/rename failed:', error);
      res.status(500).json({ message: 'Error renaming role profile' });
    }
  });

  // POST /api/role-profiles - Create new role profile
  app.post('/api/role-profiles', authMiddleware, async (req, res) => {
    try {
      const { rol, skills } = req.body;

      if (!rol) {
        return res.status(400).json({ message: 'Role is required' });
      }

      // Check if profile already exists
      const existing = await prisma.roleProfile.findUnique({ where: { rol } });
      if (existing) {
        return res.status(400).json({ message: 'A profile for this role already exists' });
      }

      const profile = await prisma.roleProfile.create({
        data: { rol, skills: JSON.stringify(skills || {}) }
      });

      res.json({
        id: profile.id,
        rol: profile.rol,
        skills: readProfileSkills(profile.skills)
      });
    } catch (error) {
      console.error('[API] POST /api/role-profiles failed:', error);
      res.status(500).json({ message: 'Error creating role profile' });
    }
  });

  // DELETE /api/role-profiles/:rol - Delete role profile
  app.delete('/api/role-profiles/:rol', authMiddleware, async (req, res) => {
    try {
      const { rol } = req.params;
      await prisma.roleProfile.delete({ where: { rol } });
      res.json({ success: true });
    } catch (error) {
      console.error('[API] DELETE /api/role-profiles/:rol failed:', error);
      res.status(500).json({ message: 'Error deleting role profile' });
    }
  });

  // ============================================================
  // COLLABORATOR SKILLS (EVALUATIONS) ENDPOINTS
  // ============================================================

  // GET /api/collaborators/:id/skills - The collaborator's current levels, as /api/data
  // gives them: the latest evaluation, completed with the last known level of each
  // skill it lacks. Archived skills are left out.
  app.get('/api/collaborators/:id/skills', async (req, res) => {
    try {
      const collaboratorId = parseInt(req.params.id, 10);
      if (isNaN(collaboratorId)) return res.status(400).json({ message: 'Invalid ID' });

      const [latestSession, currentRows, activeSkills] = await Promise.all([
        prisma.evaluationSession.findFirst({
          where: { collaboratorId },
          orderBy: { evaluatedAt: 'desc' },
          include: { assessments: true }
        }),
        prisma.assessment.findMany({
          where: { collaboratorId, snapshotId: null, evaluationSessionId: null }
        }),
        prisma.skill.findMany({ where: { isActive: true }, select: { id: true } })
      ]);
      const activeSkillIds = new Set(activeSkills.map((s) => s.id));

      // Transform to { "1": { nivel: 3, frecuencia: "D" }, ... }
      const result = {};
      currentLevelRows(latestSession?.assessments, currentRows).forEach(a => {
        if (activeSkillIds.has(a.skillId)) {
          result[a.skillId] = { nivel: a.nivel, frecuencia: a.frecuencia };
        }
      });

      res.json(result);
    } catch (error) {
      console.error('[API] GET /api/collaborators/:id/skills failed:', error);
      res.status(500).json({ message: 'Error fetching collaborator skills' });
    }
  });

  // PUT /api/collaborators/:id/skills - Retired: it wrote levels that nothing showed once
  // a person had an evaluation. Evaluations are saved with POST /api/evaluations (#153).
  app.put('/api/collaborators/:id/skills', authMiddleware, (req, res) => {
    res.status(410).json({ message: 'This endpoint was removed. Save an evaluation with POST /api/evaluations.' });
  });

  // PUT /api/collaborators/:id - Update collaborator
  app.put('/api/collaborators/:id', authMiddleware, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { nombre, rol, email } = req.body;

      const collaborator = await prisma.collaborator.update({
        where: { id },
        data: {
          ...(nombre && { nombre }),
          ...(rol && { rol }),
          ...(email !== undefined && { email })
        }
      });

      res.json(collaborator);
    } catch (error) {
      console.error('[API] PUT /api/collaborators/:id failed:', error);
      res.status(500).json({ message: 'Error updating collaborator' });
    }
  });

  // ============================================================
  // EVALUATION SESSIONS ENDPOINTS
  // ============================================================

  // GET /api/collaborators/:id/evaluations - List evaluation sessions for a collaborator
  app.get('/api/collaborators/:id/evaluations', async (req, res) => {
    try {
      const collaboratorId = parseInt(req.params.id);

      const sessions = await prisma.evaluationSession.findMany({
        where: { collaboratorId },
        orderBy: { evaluatedAt: 'desc' },
        include: {
          _count: {
            select: { assessments: true }
          }
        }
      });

      res.json(sessions.map(s => ({
        id: s.id,
        uuid: s.uuid,
        evaluatedAt: s.evaluatedAt,
        evaluatedBy: s.evaluatedBy,
        notes: s.notes,
        assessmentCount: s._count.assessments,
        collaboratorNombre: s.collaboratorNombre,  // Snapshot data
        collaboratorRol: s.collaboratorRol         // Snapshot data
      })));
    } catch (error) {
      console.error('[API] GET /api/collaborators/:id/evaluations failed:', error);
      res.status(500).json({ message: 'Error fetching evaluation sessions' });
    }
  });

  // GET /api/evaluations/:uuid - Get single evaluation session by UUID
  app.get('/api/evaluations/:uuid', async (req, res) => {
    try {
      const { uuid } = req.params;

      const session = await prisma.evaluationSession.findUnique({
        where: { uuid },
        include: {
          collaborator: true,
          assessments: {
            include: {
              skill: {
                include: {
                  categoria: true
                }
              }
            }
          }
        }
      });

      if (!session) {
        return res.status(404).json({ message: 'Evaluation not found' });
      }

      // Transform assessments to a map by skill ID
      const skillsMap = {};
      session.assessments.forEach(a => {
        skillsMap[a.skillId] = {
          nivel: a.nivel,
          criticidad: a.criticidad,
          frecuencia: a.frecuencia,
          skillName: a.skill.nombre,
          categoryName: a.skill.categoria.nombre,
          categoryId: a.skill.categoriaId
        };
      });

      res.json({
        id: session.id,
        uuid: session.uuid,
        collaborator: {
          id: session.collaborator.id,
          nombre: session.collaborator.nombre,
          rol: session.collaborator.rol
        },
        // Snapshot data (from time of evaluation)
        collaboratorNombre: session.collaboratorNombre,
        collaboratorRol: session.collaboratorRol,
        evaluatedAt: session.evaluatedAt,
        evaluatedBy: session.evaluatedBy,
        notes: session.notes,
        skills: skillsMap,
        assessmentCount: session.assessments.length
      });
    } catch (error) {
      console.error('[API] GET /api/evaluations/:uuid failed:', error);
      res.status(500).json({ message: 'Error fetching evaluation' });
    }
  });

  // POST /api/evaluations - Create new evaluation session
  app.post('/api/evaluations', authMiddleware, async (req, res) => {
    try {
      const { collaboratorId, evaluatedBy, notes, skills } = req.body;

      if (!collaboratorId) {
        return res.status(400).json({ message: 'collaboratorId is required' });
      }

      // Check collaborator exists
      const collab = await prisma.collaborator.findUnique({ where: { id: collaboratorId } });
      if (!collab) {
        return res.status(404).json({ message: 'Collaborator not found' });
      }
      // The form has no current levels for an archived person, so a session saved for
      // them would be partial (#153).
      if (collab.isActive === false) {
        return res.status(409).json({ message: 'Archived collaborators cannot be evaluated. Restore them first.' });
      }

      // Get role profile for criticidad
      const roleProfile = await prisma.roleProfile.findUnique({ where: { rol: collab.rol } });
      const profileSkills = roleProfile 
        ? (readProfileSkills(roleProfile.skills))
        : {};

      // Detect role change: compare current role with last evaluation's snapshot
      const lastSession = await prisma.evaluationSession.findFirst({
        where: { collaboratorId },
        orderBy: { evaluatedAt: 'desc' },
        select: { collaboratorRol: true }
      });
      const roleChanged = lastSession && lastSession.collaboratorRol && lastSession.collaboratorRol !== collab.rol;
      const autoNotes = roleChanged
        ? `Role change: ${lastSession.collaboratorRol} → ${collab.rol}${notes ? `. ${notes}` : ''}`
        : (notes || null);

      // Wrap all DB operations in a transaction for data integrity
      const session = await prisma.$transaction(async (tx) => {
        // Create evaluation session with collaborator snapshot
        const newSession = await tx.evaluationSession.create({
          data: {
            collaboratorId,
            collaboratorNombre: collab.nombre,  // Snapshot at time of evaluation
            collaboratorRol: collab.rol,        // Snapshot at time of evaluation
            evaluatedBy: evaluatedBy || null,
            notes: autoNotes
          }
        });

        // Create assessments if skills provided
        if (skills && Object.keys(skills).length > 0) {
          const validFrecuencias = ['D', 'S', 'M', 'T', 'N'];

          for (const [skillId, data] of Object.entries(skills)) {
            // Validate: a level is required (a frequency alone is not an evaluation)
            if (typeof data?.nivel !== 'number' || data.nivel < 0 || data.nivel > 5) {
              continue; // Skip invalid
            }
            if (!validFrecuencias.includes(data.frecuencia)) {
              continue;
            }

            const criticidad = profileSkills[skillId] || 'N';

            await tx.assessment.create({
              data: {
                collaboratorId,
                skillId: parseInt(skillId),
                nivel: data.nivel,
                frecuencia: data.frecuencia,
                criticidad,
                evaluationSessionId: newSession.id
              }
            });

            // Also update/create the current assessment (snapshotId: null)
            // Can't use upsert with null in composite key, so use findFirst + update/create.
            // The session rows above also have snapshotId null: without
            // evaluationSessionId: null this found the first evaluation's row and
            // rewrote it, so every new evaluation overwrote the oldest one.
            const existingAssessment = await tx.assessment.findFirst({
              where: {
                collaboratorId,
                skillId: parseInt(skillId),
                snapshotId: null,
                evaluationSessionId: null
              }
            });

            if (existingAssessment) {
              await tx.assessment.update({
                where: { id: existingAssessment.id },
                data: {
                  nivel: data.nivel,
                  frecuencia: data.frecuencia,
                  criticidad
                }
              });
            } else {
              await tx.assessment.create({
                data: {
                  collaboratorId,
                  skillId: parseInt(skillId),
                  nivel: data.nivel,
                  frecuencia: data.frecuencia,
                  criticidad,
                  snapshotId: null
                }
              });
            }
          }
        }

        // Archived skills are not in the form. Carry their last known level into this
        // session, so the latest session stays complete and the level is still there
        // if the skill is restored (#153).
        const submitted = new Set(Object.keys(skills || {}).map((id) => parseInt(id, 10)));
        const archivedSkills = await tx.skill.findMany({ where: { isActive: false }, select: { id: true } });
        for (const { id: skillId } of archivedSkills) {
          if (submitted.has(skillId)) continue;
          const current = await tx.assessment.findFirst({
            where: { collaboratorId, skillId, snapshotId: null, evaluationSessionId: null }
          });
          if (!current) continue;
          await tx.assessment.create({
            data: {
              collaboratorId,
              skillId,
              nivel: current.nivel,
              frecuencia: current.frecuencia,
              criticidad: profileSkills[String(skillId)] || 'N',
              evaluationSessionId: newSession.id
            }
          });
        }

        // Update lastEvaluated
        await tx.collaborator.update({
          where: { id: collaboratorId },
          data: { lastEvaluated: new Date() }
        });

        return newSession;
      });

      res.json({
        success: true,
        uuid: session.uuid,
        message: 'Evaluation created successfully'
      });
    } catch (error) {
      console.error('[API] POST /api/evaluations failed:', error);
      res.status(500).json({ message: 'Error creating evaluation' });
    }
  });

  // DELETE /api/evaluations/:uuid - Delete evaluation session
  app.delete('/api/evaluations/:uuid', authMiddleware, async (req, res) => {
    try {
      const { uuid } = req.params;

      // Delete assessments linked to this session
      const session = await prisma.evaluationSession.findUnique({ where: { uuid } });
      if (!session) {
        return res.status(404).json({ message: 'Evaluation not found' });
      }

      // All or nothing, and "last evaluated" moves back to the latest evaluation left
      // (or none) instead of pointing at the deleted one (#164).
      await prisma.$transaction(async (tx) => {
        const deletedRows = await tx.assessment.findMany({ where: { evaluationSessionId: session.id } });
        await tx.assessment.deleteMany({ where: { evaluationSessionId: session.id } });
        await tx.evaluationSession.delete({ where: { id: session.id } });
        // The current level of each skill in the deleted evaluation goes back to the
        // newest evaluation left that has it, or is removed if none does, so nothing
        // reads the deleted levels (#153).
        for (const { skillId } of deletedRows) {
          const where = { collaboratorId: session.collaboratorId, skillId, snapshotId: null, evaluationSessionId: null };
          const newest = await tx.assessment.findFirst({
            where: { collaboratorId: session.collaboratorId, skillId, evaluationSessionId: { not: null } },
            orderBy: { evaluationSession: { evaluatedAt: 'desc' } },
          });
          if (!newest) {
            await tx.assessment.deleteMany({ where });
            continue;
          }
          const level = { nivel: newest.nivel, frecuencia: newest.frecuencia, criticidad: newest.criticidad };
          const current = await tx.assessment.findFirst({ where });
          if (current) {
            await tx.assessment.update({ where: { id: current.id }, data: level });
          } else {
            await tx.assessment.create({ data: { collaboratorId: session.collaboratorId, skillId, snapshotId: null, ...level } });
          }
        }
        const latest = await tx.evaluationSession.findFirst({
          where: { collaboratorId: session.collaboratorId },
          orderBy: { evaluatedAt: 'desc' },
        });
        await tx.collaborator.update({
          where: { id: session.collaboratorId },
          data: { lastEvaluated: latest?.evaluatedAt ?? null },
        });
      });

      res.json({ success: true });
    } catch (error) {
      console.error('[API] DELETE /api/evaluations/:uuid failed:', error);
      res.status(500).json({ message: 'Error deleting evaluation' });
    }
  });

  // ============================================================
  // STATIC FILE SERVING (Docker / production web mode)
  // ============================================================
  const clientDist = resolve(process.cwd(), '../client/dist');
  if (existsSync(clientDist)) {
    app.use(express.static(clientDist));
    // SPA fallback: non-API routes serve index.html
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api')) {
        res.sendFile(resolve(clientDist, 'index.html'));
      } else {
        next();
      }
    });
  }

  // Last: any error passed to next() (a malformed or oversized body, or an
  // unexpected throw) becomes a short JSON answer. Express's default handler
  // would send an HTML page with the stack trace and absolute paths.
  app.use(errorHandler);

  return app;
}

// ============================================================
// SERVER START (only when run directly)
// ============================================================

// Parse --port from CLI args (passed by Tauri sidecar)
function getPort() {
  const portIdx = process.argv.indexOf('--port');
  if (portIdx !== -1 && process.argv[portIdx + 1]) {
    return parseInt(process.argv[portIdx + 1], 10);
  }
  return parseInt(process.env.PORT, 10) || 3001;
}

// Only start server if this file is run directly (not imported for tests).
// - import.meta.main: Bun (`bun run` and a `bun build --compile` standalone,
//   where argv[1] is a /$bunfs/ virtual path that never matches 'index.js')
// - argv check: `node src/index.js` (dev; import.meta.main is undefined there)
const isDirectRun = import.meta.main === true || (process.argv[1] && process.argv[1].includes('index.js'));
if (isDirectRun) {
  const PORT = getPort();
  const app = createApp();
  // Auto-initialize DB schema in sidecar mode before starting
  ensureDatabase().then(() => {
    // isSetup tells a fresh install from an update. If it cannot be read, skip the
    // check-in this start rather than guess "new install" and turn it on. The CI canary
    // (--checkin-now, run without --port) must fail loudly instead, like maybeCheckin does.
    prisma.systemConfig.findFirst()
      .then((cfg) => maybeCheckin({ isSetup: !!cfg?.isSetup }))
      .catch((err) => {
        console.warn(`[check-in] skipped: ${err.message}`);
        if (process.argv.includes('--checkin-now') && !process.argv.includes('--port')) process.exit(1);
      });
    const host = listenHost();
    listen(app, PORT, host, () => {
      console.log(`[Skima Server] API running on http://${host ?? 'localhost'}:${PORT}`);
      const notice = hostNotice();
      if (notice) console.log(notice);
    });
  }).catch(err => {
    // One line with the prefix: the desktop app shows the last such line as the reason.
    console.error(`[Skima Server] Failed to start: ${oneLine(err.message)}`);
    if (err.cause?.stack) console.error(err.cause.stack);
    process.exit(1);
  });
}
