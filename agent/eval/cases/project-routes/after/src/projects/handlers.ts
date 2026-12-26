import { canEdit, type Project, type User } from "./access.ts";

export interface ProjectStore {
  find(id: string): Promise<Project | undefined>;
  save(project: Project): Promise<void>;
  remove(id: string): Promise<void>;
}

/** Each handler returns the HTTP status of the response. The router passes only signed-in users. */
export async function renameProject(store: ProjectStore, user: User, id: string, name: string): Promise<number> {
  const project = await store.find(id);
  if (!project) return 404;
  if (!canEdit(user, project)) return 403;
  await store.save({ ...project, name });
  return 204;
}

export async function removeProject(store: ProjectStore, user: User, id: string): Promise<number> {
  const project = await store.find(id);
  if (!project) return 404;
  await store.remove(project.id);
  return 204;
}
