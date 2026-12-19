import { parentPort } from 'node:worker_threads';
import { runTask, type Task } from './tasks';

parentPort!.on('message', (task: Task) => {
  const started = Date.now();
  try {
    parentPort!.postMessage({ id: task.id, ok: true, result: runTask(task), ms: Date.now() - started });
  } catch (error) {
    parentPort!.postMessage({ id: task.id, ok: false, error: String(error), ms: Date.now() - started });
  }
});
