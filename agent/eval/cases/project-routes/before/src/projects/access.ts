export interface User {
  id: string;
}

export interface Project {
  id: string;
  name: string;
  ownerId: string;
}

export function canEdit(user: User, project: Project): boolean {
  return project.ownerId === user.id;
}
