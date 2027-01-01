import config from '../config.js';
import { generateProjectKey } from '../utils/encryption.js';
import { createProjectStorage, deleteProject as deleteProjectFiles } from '../utils/fileManager.js';
import { parsePositiveIntegerParam, requireAuth } from '../utils/request.js';

export async function projectRoutes(fastify, options) {
  fastify.addHook('preHandler', requireAuth);

  fastify.get('/', async (request, reply) => {
    try {
      fastify.db.updateUserLastAccess(request.session.userId);
      const ownProjects = fastify.db.getProjects(request.session.userId);
      const sharedProjects = fastify.db.getSharedProjects(request.session.userId);
      const currentUser = fastify.db.getUserById(request.session.userId);
      
      const stripKey = (p) => {
        const { encryption_key, ...rest } = p;
        return rest;
      };
      const projects = [
        ...ownProjects.map(p => ({ ...stripKey(p), isOwner: true, isShared: false, owner_username: currentUser?.username || null })),
        ...sharedProjects.map(p => ({ ...stripKey(p), isOwner: false, isShared: true }))
      ];
      
      return projects;
    } catch (err) {
      fastify.log.error(err);
      return reply.code(500).send({ error: 'Server error' });
    }
  });

  fastify.post('/', async (request, reply) => {
    try {
      const { name } = request.body;
      
      if (!name || typeof name !== 'string') {
        return reply.code(400).send({ error: 'Invalid project name' });
      }

      const trimmedName = name.trim();
      if (trimmedName.length < 1 || trimmedName.length > 100) {
        return reply.code(400).send({ error: 'Project name must be 1-100 characters' });
      }

      const existingProjects = fastify.db.getProjects(request.session.userId);
      if (existingProjects.length >= config.limits.maxProjects) {
        return reply.code(400).send({ error: `Maximum ${config.limits.maxProjects} projects allowed` });
      }

      if (fastify.db.getProjectByUserIdAndName(request.session.userId, trimmedName)) {
        return reply.code(409).send({ error: 'Project with this name already exists' });
      }

      const encryptionKey = generateProjectKey();
      let result;
      try {
        result = fastify.db.createProject(request.session.userId, trimmedName, encryptionKey);
      } catch (createErr) {
        if (createErr && String(createErr.code || '').startsWith('SQLITE_CONSTRAINT')) {
          return reply.code(409).send({ error: 'Project with this name already exists' });
        }
        throw createErr;
      }
      const projectId = result.lastInsertRowid;

      try {
        await createProjectStorage(projectId);
      } catch (storageErr) {
        fastify.db.deleteProject(projectId, request.session.userId);
        throw storageErr;
      }

      return { id: projectId, name: trimmedName };
    } catch (err) {
      fastify.log.error(err);
      return reply.code(500).send({ error: 'Server error' });
    }
  });

  fastify.delete('/:id', async (request, reply) => {
    try {
      const projectId = parsePositiveIntegerParam(request, 'id');
      
      if (!projectId) {
        return reply.code(400).send({ error: 'Invalid project ID' });
      }
      
      const project = fastify.db.getProject(projectId, request.session.userId);
      if (!project) {
        return reply.code(404).send({ error: 'Project not found' });
      }

      try {
        await deleteProjectFiles(projectId);
      } catch (err) {
        fastify.log.error('Error deleting project files:', err);
      }

      const result = fastify.db.deleteProject(projectId, request.session.userId);
      if (!result || result.changes === 0) {
        return reply.code(500).send({ error: 'Failed to delete project' });
      }

      if (fastify.io) {
        fastify.io.to(`project:${projectId}`).emit('project-deleted', { projectId });
        fastify.io.in(`project:${projectId}`).socketsLeave(`project:${projectId}`);
      }

      return { success: true };
    } catch (err) {
      fastify.log.error(err);
      return reply.code(500).send({ error: 'Server error' });
    }
  });

  fastify.get('/:projectId/role/:userId', async (request, reply) => {
    try {
      const projectId = parsePositiveIntegerParam(request, 'projectId');
      const userId = parsePositiveIntegerParam(request, 'userId');
      
      if (!projectId || !userId) {
        return reply.code(400).send({ error: 'Invalid IDs' });
      }
      
      if (request.session.userId !== userId) {
        return reply.code(403).send({ error: 'Access denied' });
      }
      
      if (!fastify.db.hasProjectAccess(projectId, userId)) {
        return reply.code(403).send({ error: 'Access denied' });
      }
      
      const role = fastify.db.getUserRole(projectId, userId);
      if (!role) {
        return reply.code(404).send({ error: 'Role not found' });
      }
      
      return { role };
    } catch (err) {
      fastify.log.error(err);
      return reply.code(500).send({ error: 'Server error' });
    }
  });
}

