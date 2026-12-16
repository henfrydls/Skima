import express from 'express';
import { readProfileSkills } from '../profileSkills.js';
import { prisma } from '../db.js';
import { authMiddleware } from '../middleware/auth.js';

const router = express.Router();

// ============================================================
// DEVELOPMENT PLANS - CRUD
// ============================================================

// TODO: Add rate limiting on POST endpoints (express-rate-limit)
// See Sprint 7.5 audit item 7.5.4

// NOTE: GET endpoints are intentionally public (no authMiddleware) for MVP.
// The app is single-user/local-first. When multi-user auth is added,
// protect these with authMiddleware. See Sprint 7.5 audit item 7.5.1.

// GET /api/development-plans — list all plans (optional filters)
router.get('/development-plans', async (req, res) => {
  try {
    const { collaboratorId, status } = req.query;
    const where = {};

    if (collaboratorId) {
      const parsedCollabId = parseInt(collaboratorId, 10);
      if (isNaN(parsedCollabId)) return res.status(400).json({ message: 'Invalid collaborator ID' });
      where.collaboratorId = parsedCollabId;
    }
    if (status) {
      where.status = status;
    }

    const plans = await prisma.developmentPlan.findMany({
      where,
      include: {
        collaborator: true,
        goals: {
          include: { actions: true, skill: { select: { id: true, nombre: true } } },
          orderBy: { sortOrder: 'asc' }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    res.json(plans);
  } catch (error) {
    console.error('[API] GET /api/development-plans failed:', error);
    res.status(500).json({ message: 'Error fetching development plans' });
  }
});

// GET /api/development-plans/:id — get plan detail with nested goals and actions
router.get('/development-plans/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ message: 'Invalid ID' });

    const plan = await prisma.developmentPlan.findUnique({
      where: { id },
      include: {
        collaborator: true,
        goals: {
          include: { actions: true, skill: { select: { id: true, nombre: true } } },
          orderBy: { sortOrder: 'asc' }
        }
      }
    });

    if (!plan) {
      return res.status(404).json({ message: 'Development plan not found' });
    }

    res.json(plan);
  } catch (error) {
    console.error('[API] GET /api/development-plans/:id failed:', error);
    res.status(500).json({ message: 'Error fetching development plan' });
  }
});

// POST /api/development-plans — create plan
router.post('/development-plans', authMiddleware, async (req, res) => {
  try {
    const { collaboratorId, title, description, targetRole, startDate, endDate } = req.body;

    if (!collaboratorId || !title) {
      return res.status(400).json({ message: 'collaboratorId and title are required' });
    }
    const parsedCollaboratorId = parseInt(collaboratorId, 10);
    if (isNaN(parsedCollaboratorId)) return res.status(400).json({ message: 'Invalid collaborator ID' });
    if (title.length > 255) {
      return res.status(400).json({ message: 'Title must be under 255 characters' });
    }
    if (description && description.length > 2000) {
      return res.status(400).json({ message: 'Description must be under 2000 characters' });
    }
    if (startDate && endDate && new Date(endDate) < new Date(startDate)) {
      return res.status(400).json({ message: 'End date must be after start date' });
    }

    const plan = await prisma.developmentPlan.create({
      data: {
        collaboratorId: parsedCollaboratorId,
        title,
        description: description || null,
        targetRole: targetRole || null,
        startDate: startDate ? new Date(startDate) : null,
        endDate: endDate ? new Date(endDate) : null
      },
      include: {
        collaborator: true,
        goals: { include: { actions: true } }
      }
    });

    res.status(201).json(plan);
  } catch (error) {
    console.error('[API] POST /api/development-plans failed:', error);
    res.status(500).json({ message: 'Error creating development plan' });
  }
});

// PUT /api/development-plans/:id — update plan
router.put('/development-plans/:id', authMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ message: 'Invalid ID' });
    const { title, description, targetRole, status, startDate, endDate } = req.body;

    const VALID_PLAN_STATUSES = ['draft', 'active', 'completed', 'cancelled'];
    if (status && !VALID_PLAN_STATUSES.includes(status)) {
      return res.status(400).json({ message: `Invalid status. Must be one of: ${VALID_PLAN_STATUSES.join(', ')}` });
    }
    if (title && title.length > 255) {
      return res.status(400).json({ message: 'Title must be under 255 characters' });
    }
    if (startDate && endDate && new Date(endDate) < new Date(startDate)) {
      return res.status(400).json({ message: 'End date must be after start date' });
    }

    const data = {};
    if (title !== undefined) data.title = title;
    if (description !== undefined) data.description = description;
    if (targetRole !== undefined) data.targetRole = targetRole;
    if (startDate !== undefined) data.startDate = startDate ? new Date(startDate) : null;
    if (endDate !== undefined) data.endDate = endDate ? new Date(endDate) : null;

    if (status !== undefined) {
      data.status = status;
      if (status === 'completed') {
        data.completedAt = new Date();
      } else {
        data.completedAt = null;
      }
    }

    const plan = await prisma.developmentPlan.update({
      where: { id },
      data,
      include: {
        collaborator: true,
        goals: { include: { actions: true } }
      }
    });

    res.json(plan);
  } catch (error) {
    console.error('[API] PUT /api/development-plans/:id failed:', error);
    res.status(500).json({ message: 'Error updating development plan' });
  }
});

// DELETE /api/development-plans/:id — delete plan (cascade)
router.delete('/development-plans/:id', authMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ message: 'Invalid ID' });

    // Prisma cascade handles goals+actions deletion
    await prisma.developmentPlan.delete({ where: { id } });

    res.json({ message: 'Development plan deleted' });
  } catch (error) {
    console.error('[API] DELETE /api/development-plans/:id failed:', error);
    res.status(500).json({ message: 'Error deleting development plan' });
  }
});

// ============================================================
// DEVELOPMENT GOALS - CRUD
// ============================================================

// POST /api/development-plans/:planId/goals — create goal
router.post('/development-plans/:planId/goals', authMiddleware, async (req, res) => {
  try {
    const planId = parseInt(req.params.planId, 10);
    if (isNaN(planId)) return res.status(400).json({ message: 'Invalid plan ID' });
    const { title, description, skillId, currentLevel, targetLevel, priority, targetDate } = req.body;

    if (!title) {
      return res.status(400).json({ message: 'title is required' });
    }
    if (title.length > 255) {
      return res.status(400).json({ message: 'Title must be under 255 characters' });
    }

    // Verify plan exists
    const plan = await prisma.developmentPlan.findUnique({ where: { id: planId } });
    if (!plan) {
      return res.status(404).json({ message: 'Development plan not found' });
    }

    const goal = await prisma.developmentGoal.create({
      data: {
        planId,
        title,
        description: description || null,
        skillId: skillId ? parseInt(skillId, 10) : null,
        currentLevel: currentLevel != null ? parseFloat(currentLevel) : null,
        targetLevel: targetLevel != null ? parseFloat(targetLevel) : null,
        priority: priority != null ? parseInt(priority, 10) : 2,
        targetDate: targetDate ? new Date(targetDate) : null
      },
      include: { actions: true }
    });

    // Reopen completed plan — adding a new goal means it's no longer complete
    if (plan.status === 'completed') {
      await prisma.developmentPlan.update({
        where: { id: planId },
        data: { status: 'active', completedAt: null }
      });
    }

    res.status(201).json(goal);
  } catch (error) {
    console.error('[API] POST /api/development-plans/:planId/goals failed:', error);
    res.status(500).json({ message: 'Error creating development goal' });
  }
});

// PUT /api/development-goals/:id — update goal
router.put('/development-goals/:id', authMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ message: 'Invalid ID' });
    const { title, description, skillId, currentLevel, targetLevel, priority, status, targetDate, sortOrder } = req.body;

    const VALID_GOAL_STATUSES = ['not_started', 'in_progress', 'completed', 'cancelled'];
    if (status && !VALID_GOAL_STATUSES.includes(status)) {
      return res.status(400).json({ message: `Invalid status. Must be one of: ${VALID_GOAL_STATUSES.join(', ')}` });
    }

    const data = {};
    if (title !== undefined) data.title = title;
    if (description !== undefined) data.description = description;
    if (skillId !== undefined) data.skillId = skillId ? parseInt(skillId, 10) : null;
    if (currentLevel !== undefined) data.currentLevel = currentLevel != null ? parseFloat(currentLevel) : null;
    if (targetLevel !== undefined) data.targetLevel = targetLevel != null ? parseFloat(targetLevel) : null;
    if (priority !== undefined) data.priority = parseInt(priority, 10);
    if (targetDate !== undefined) data.targetDate = targetDate ? new Date(targetDate) : null;
    if (sortOrder !== undefined) data.sortOrder = parseInt(sortOrder, 10);

    if (status !== undefined) {
      data.status = status;
      if (status === 'completed') {
        data.completedAt = new Date();
      } else {
        data.completedAt = null;
      }
    }

    const goal = await prisma.developmentGoal.update({
      where: { id },
      data,
      include: { actions: true }
    });

    res.json(goal);
  } catch (error) {
    console.error('[API] PUT /api/development-goals/:id failed:', error);
    res.status(500).json({ message: 'Error updating development goal' });
  }
});

// DELETE /api/development-goals/:id — delete goal
router.delete('/development-goals/:id', authMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ message: 'Invalid ID' });
    await prisma.developmentGoal.delete({ where: { id } });
    res.json({ message: 'Development goal deleted' });
  } catch (error) {
    console.error('[API] DELETE /api/development-goals/:id failed:', error);
    res.status(500).json({ message: 'Error deleting development goal' });
  }
});

// ============================================================
// DEVELOPMENT ACTIONS - CRUD
// ============================================================

// POST /api/development-goals/:goalId/actions — create action
router.post('/development-goals/:goalId/actions', authMiddleware, async (req, res) => {
  try {
    const goalId = parseInt(req.params.goalId, 10);
    if (isNaN(goalId)) return res.status(400).json({ message: 'Invalid goal ID' });
    const { title, description, actionType, dueDate } = req.body;

    if (!title) {
      return res.status(400).json({ message: 'title is required' });
    }
    if (title.length > 255) {
      return res.status(400).json({ message: 'Title must be under 255 characters' });
    }
    const VALID_ACTION_TYPES = ['experience', 'social', 'formal', 'self_directed'];
    if (actionType && !VALID_ACTION_TYPES.includes(actionType)) {
      return res.status(400).json({ message: `Invalid action type. Must be one of: ${VALID_ACTION_TYPES.join(', ')}` });
    }

    // Verify goal exists
    const goal = await prisma.developmentGoal.findUnique({ where: { id: goalId } });
    if (!goal) {
      return res.status(404).json({ message: 'Development goal not found' });
    }

    const action = await prisma.developmentAction.create({
      data: {
        goalId,
        title,
        description: description || null,
        actionType: actionType || 'experience',
        dueDate: dueDate ? new Date(dueDate) : null
      }
    });

    // Reopen completed goal — adding a new action means it's no longer complete
    if (goal.status === 'completed') {
      await prisma.developmentGoal.update({
        where: { id: goalId },
        data: { status: 'in_progress', completedAt: null }
      });

      // Also reopen the parent plan if it was completed
      const parentPlan = await prisma.developmentPlan.findUnique({ where: { id: goal.planId } });
      if (parentPlan?.status === 'completed') {
        await prisma.developmentPlan.update({
          where: { id: goal.planId },
          data: { status: 'active', completedAt: null }
        });
      }
    }

    res.status(201).json(action);
  } catch (error) {
    console.error('[API] POST /api/development-goals/:goalId/actions failed:', error);
    res.status(500).json({ message: 'Error creating development action' });
  }
});

// PUT /api/development-actions/:id — update action
router.put('/development-actions/:id', authMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ message: 'Invalid ID' });
    const { title, description, actionType, status, dueDate, completedAt, evidence, sortOrder } = req.body;

    const VALID_ACTION_STATUSES = ['not_started', 'in_progress', 'completed', 'skipped'];
    if (status && !VALID_ACTION_STATUSES.includes(status)) {
      return res.status(400).json({ message: `Invalid status. Must be one of: ${VALID_ACTION_STATUSES.join(', ')}` });
    }
    if (evidence && evidence.length > 2000) {
      return res.status(400).json({ message: 'Evidence must be under 2000 characters' });
    }

    // Validate an explicit completion date if provided. Allows backdating (a user
    // finished the action in the past), but rejects invalid dates and future dates
    // — you can't complete something later than now. 24h tolerance so a date-only
    // "today" from any timezone is never wrongly rejected.
    let parsedCompletedAt;
    const hasCompletedAt = completedAt !== undefined && completedAt !== null && completedAt !== '';
    if (hasCompletedAt) {
      if (typeof completedAt !== 'string') {
        return res.status(400).json({ message: 'Invalid completion date' });
      }
      parsedCompletedAt = new Date(completedAt);
      if (isNaN(parsedCompletedAt.getTime())) {
        return res.status(400).json({ message: 'Invalid completion date' });
      }
      if (parsedCompletedAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
        return res.status(400).json({ message: 'Completion date cannot be in the future' });
      }
    }

    const data = {};
    if (title !== undefined) data.title = title;
    if (description !== undefined) data.description = description;
    if (actionType !== undefined) data.actionType = actionType;
    if (dueDate !== undefined) data.dueDate = dueDate ? new Date(dueDate) : null;
    if (evidence !== undefined) data.evidence = evidence;
    if (sortOrder !== undefined) data.sortOrder = parseInt(sortOrder, 10);

    if (status !== undefined) {
      data.status = status;
      if (status === 'completed') {
        // Use the explicit (possibly backdated) date if given, else stamp now.
        data.completedAt = parsedCompletedAt || new Date();
      } else {
        data.completedAt = null;
      }
    } else if (completedAt !== undefined) {
      // Editing the completion date without changing status (e.g. backdating an
      // already-completed action). Empty/null clears it.
      data.completedAt = hasCompletedAt ? parsedCompletedAt : null;
    }

    const action = await prisma.developmentAction.update({
      where: { id },
      data
    });

    res.json(action);
  } catch (error) {
    console.error('[API] PUT /api/development-actions/:id failed:', error);
    res.status(500).json({ message: 'Error updating development action' });
  }
});

// DELETE /api/development-actions/:id — delete action
router.delete('/development-actions/:id', authMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ message: 'Invalid ID' });
    await prisma.developmentAction.delete({ where: { id } });
    res.json({ message: 'Development action deleted' });
  } catch (error) {
    console.error('[API] DELETE /api/development-actions/:id failed:', error);
    res.status(500).json({ message: 'Error deleting development action' });
  }
});

// ============================================================
// GAP SUGGESTION
// ============================================================

// Default target levels by criticality
const TARGET_LEVELS = {
  C: 4.0,  // Critical: target mastery
  I: 3.5,  // Important: target strength
  D: 2.5   // Desired: target competent
};

// GET /api/collaborators/:id/suggested-goals — suggest goals based on skill gaps
router.get('/collaborators/:id/suggested-goals', async (req, res) => {
  try {
    const collaboratorId = parseInt(req.params.id, 10);
    if (isNaN(collaboratorId)) return res.status(400).json({ message: 'Invalid ID' });

    // Get the collaborator with their role
    const collaborator = await prisma.collaborator.findUnique({
      where: { id: collaboratorId }
    });

    if (!collaborator) {
      return res.status(404).json({ message: 'Collaborator not found' });
    }

    // Get role profile for their role
    const roleProfile = await prisma.roleProfile.findUnique({
      where: { rol: collaborator.rol }
    });

    if (!roleProfile) {
      return res.json([]); // No profile = no suggestions
    }

    const roleSkills = readProfileSkills(roleProfile.skills);

    // Get collaborator's latest assessments (most recent per skill)
    const assessments = await prisma.assessment.findMany({
      where: { collaboratorId },
      include: { skill: true },
      orderBy: { createdAt: 'desc' }
    });

    // Build map of latest assessment per skill
    const skillLevels = new Map();
    for (const a of assessments) {
      if (!skillLevels.has(a.skillId)) {
        skillLevels.set(a.skillId, a.nivel);
      }
    }

    // Batch fetch all skills upfront to avoid N+1 queries (Sprint 7.5 audit item 7.5.3)
    const skillIds = Object.keys(roleSkills).map(id => parseInt(id, 10));
    // Archived skills get no suggested goal (#162).
    const allSkills = await prisma.skill.findMany({ where: { id: { in: skillIds }, isActive: true } });
    const skillMap = new Map(allSkills.map(s => [s.id, s]));

    // Calculate gaps
    const gaps = [];
    for (const [skillIdStr, criticality] of Object.entries(roleSkills)) {
      if (criticality === 'N') continue; // Not applicable

      const skillId = parseInt(skillIdStr, 10);
      const currentLevel = skillLevels.get(skillId) ?? 0;
      const targetLevel = TARGET_LEVELS[criticality] || 3.0;
      const gapSize = targetLevel - currentLevel;

      if (gapSize > 0) {
        const skill = skillMap.get(skillId);
        if (!skill) continue;

        gaps.push({
          skillId,
          skillName: skill.nombre,
          currentLevel,
          targetLevel,
          gapSize: Math.round(gapSize * 10) / 10,
          suggestedTitle: `Improve ${skill.nombre} from ${currentLevel} to ${targetLevel}`
        });
      }
    }

    // Sort by gap size descending, limit to 5
    gaps.sort((a, b) => b.gapSize - a.gapSize);
    const topGaps = gaps.slice(0, 5);

    res.json(topGaps);
  } catch (error) {
    console.error('[API] GET /api/collaborators/:id/suggested-goals failed:', error);
    res.status(500).json({ message: 'Error fetching suggested goals' });
  }
});

// ============================================================
// PROGRESS COMPUTATION
// ============================================================

// GET /api/development-plans/:id/progress — computed progress
router.get('/development-plans/:id/progress', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ message: 'Invalid ID' });

    const plan = await prisma.developmentPlan.findUnique({
      where: { id },
      include: {
        goals: {
          include: { actions: true }
        }
      }
    });

    if (!plan) {
      return res.status(404).json({ message: 'Development plan not found' });
    }

    // Calculate progress for each goal
    const goalsProgress = plan.goals
      .filter(g => g.status !== 'cancelled')
      .map(goal => {
        const totalActions = goal.actions.filter(a => a.status !== 'skipped').length;
        const completedActions = goal.actions.filter(a => a.status === 'completed').length;
        // All actions skipped: nothing left to do, so the goal is done. No actions at
        // all: nothing done yet. The client's lib/developmentProgress.js agrees (#197).
        const allSkipped = goal.actions.length > 0 && totalActions === 0;
        const progress = totalActions > 0
          ? Math.round((completedActions / totalActions) * 100)
          : (allSkipped ? 100 : 0);

        return {
          id: goal.id,
          title: goal.title,
          progress,
          actionsSummary: {
            total: goal.actions.length,
            completed: completedActions,
            inProgress: goal.actions.filter(a => a.status === 'in_progress').length,
            notStarted: goal.actions.filter(a => a.status === 'not_started').length,
            skipped: goal.actions.filter(a => a.status === 'skipped').length
          }
        };
      });

    // Plan progress = average of non-cancelled goal progress
    const planProgress = goalsProgress.length > 0
      ? Math.round(goalsProgress.reduce((sum, g) => sum + g.progress, 0) / goalsProgress.length)
      : 0;

    res.json({
      planProgress,
      goals: goalsProgress
    });
  } catch (error) {
    console.error('[API] GET /api/development-plans/:id/progress failed:', error);
    res.status(500).json({ message: 'Error computing plan progress' });
  }
});

export default router;
