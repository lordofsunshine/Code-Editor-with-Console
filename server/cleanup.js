import cron from 'node-cron';
import config from './config.js';
import { deleteProject as deleteProjectFiles } from './utils/fileManager.js';

export async function runCleanup(db) {
  const inactiveDays = config.cleanup.inactiveDays || 90;

  if (!Number.isInteger(inactiveDays) || inactiveDays <= 0) {
    console.error('Invalid inactiveDays config');
    return;
  }

  const inactiveUsers = db.getInactiveUsers(inactiveDays);
  let deletedUsers = 0;
  let transferredProjects = 0;
  let deletedProjects = 0;

  for (const user of inactiveUsers) {
    const projects = db.getProjects(user.id);
    for (const project of projects) {
      const collaborator = db.getActiveCollaborator(project.id, inactiveDays);
      if (collaborator) {
        db.transferProjectOwnership(project.id, collaborator.user_id);
        transferredProjects += 1;
      } else {
        try {
          await deleteProjectFiles(project.id);
        } catch (err) {
          console.error(`Error deleting files for project ${project.id}:`, err);
        }
        deletedProjects += 1;
      }
    }
    db.deleteUserById(user.id);
    deletedUsers += 1;
  }

  const oldChats = db.deleteOldChatMessages();
  db.cleanupExpiredSessions();
  db.optimize();
  console.log(`Cleanup finished: users=${deletedUsers}, transferred=${transferredProjects}, projects=${deletedProjects}, chatRows=${oldChats.changes || 0}`);
}

export function initCleanupTasks(db) {
  if (!config.cleanup.enableAutoCleanup) {
    console.log('Auto cleanup disabled in config');
    return;
  }

  cron.schedule('0 3 * * *', async () => {
    console.log('Running cleanup tasks...');
    try {
      await runCleanup(db);
    } catch (err) {
      console.error('Cleanup error:', err);
    }
  });

  cron.schedule('0 4 * * 0', () => {
    console.log('Running weekly vacuum...');
    try {
      db.vacuum();
      console.log('Database vacuumed');
    } catch (err) {
      console.error('Vacuum error:', err);
    }
  });

  console.log('Cleanup tasks scheduled');
}
