import type { ClientSession } from 'mongoose';
import type { ProjectFile } from './project-files';

export interface ProjectIssue {
  projectId: string;
  photos: ProjectFile[];
  save(session: ClientSession, record: IssuedPack): Promise<void>;
}
export type IssuedPack = { packId: string | null; items: { id: string; companyId: string; number: string }[] };
