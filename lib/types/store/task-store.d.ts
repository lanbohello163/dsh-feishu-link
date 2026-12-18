import type { TaskRecord } from '../types.js';
export interface TaskStore {
    get(taskId: string): TaskRecord | undefined;
    put(taskId: string, task: TaskRecord): Promise<void>;
    list(): TaskRecord[];
}
//# sourceMappingURL=task-store.d.ts.map