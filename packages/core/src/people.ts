import type { Contract, Meeting, MentionTodo, Milestone, Person, Project, RiskItem, SignalCapture, WorkItem, Worklog } from './types/pmbook.ts';

/** Person data accepted from an editor, independent of persistence and UI. */
export interface PersonInput {
  name: string;
  title?: string;
  dept?: string;
  capacityHours?: number;
  external?: boolean;
  temporary?: boolean;
  phone?: string;
  email?: string;
  company?: string;
  notes?: string;
  tags?: string[];
}
export type PersonPatch = Partial<PersonInput>;

/** Prepare a new person after the caller has allocated a unique identifier. */
export function createPersonRecord(input: PersonInput, id: string): Person {
  const name = input.name.trim();
  return {
    id, name, short: name.slice(0, 1),
    title: input.title?.trim() || '项目成员',
    dept: input.dept?.trim() || '项目组',
    capacityHours: input.external ? 0 : Number(input.capacityHours) || 40,
    external: Boolean(input.external),
    ...(input.temporary ? { temporary: true } : {}),
    ...(input.phone?.trim() ? { phone: input.phone.trim() } : {}),
    ...(input.email?.trim() ? { email: input.email.trim() } : {}),
    ...(input.company?.trim() ? { company: input.company.trim() } : {}),
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    tags: input.tags && input.tags.length > 0 ? input.tags : ['协作成员'],
  };
}

/** Apply established editing rules to the existing identity, preserving object references. */
export function updatePersonRecord(person: Person, patch: PersonPatch): void {
  if (patch.name !== undefined && patch.name.trim()) {
    person.name = patch.name.trim();
    person.short = person.name.slice(0, 1);
  }
  if (patch.title !== undefined) person.title = patch.title.trim() || '项目成员';
  if (patch.dept !== undefined) person.dept = patch.dept.trim() || '项目组';
  if (patch.external !== undefined) person.external = Boolean(patch.external);
  if (patch.temporary !== undefined) person.temporary = Boolean(patch.temporary);
  if (patch.phone !== undefined) person.phone = patch.phone.trim();
  if (patch.email !== undefined) person.email = patch.email.trim();
  if (patch.company !== undefined) person.company = patch.company.trim();
  if (patch.notes !== undefined) person.notes = patch.notes.trim();
  if (patch.capacityHours !== undefined) {
    person.capacityHours = person.external ? 0 : Math.max(0, Number(patch.capacityHours) || 0);
  } else if (person.external) {
    person.capacityHours = 0;
  }
  if (patch.tags !== undefined) person.tags = patch.tags;
}

export interface PersonVisibility {
  status?: 'active' | 'archived' | 'all';
  includeExternal?: boolean;
  includeTemporary?: boolean;
}

/** Default to active internal people; other contexts opt into broader visibility. */
export function selectPeople(people: readonly Person[], options: PersonVisibility = {}): Person[] {
  const status = options.status ?? 'active';
  return people.filter((person) => {
    if (status === 'active' && person.archived) return false;
    if (status === 'archived' && !person.archived) return false;
    if (!options.includeExternal && person.external) return false;
    if (!options.includeTemporary && person.temporary) return false;
    return true;
  });
}

export interface PersonHistory {
  worklogs: readonly Pick<Worklog, 'personId' | 'recorderId'>[];
  workItems: readonly Pick<WorkItem, 'ownerId' | 'participantIds' | 'assignments' | 'actions'>[];
  projects: readonly Pick<Project, 'members'>[];
  meetings: readonly Pick<Meeting, 'attendees' | 'candidates'>[];
  milestones: readonly Pick<Milestone, 'ownerId'>[];
  risks: readonly Pick<RiskItem, 'ownerId'>[];
  contracts: readonly Pick<Contract, 'teams'>[];
  signals: readonly Pick<SignalCapture, 'mentions'>[];
  mentionTodos: readonly Pick<MentionTodo, 'personId'>[];
}

/** Existing references require archiving, so historical work remains attributable. */
export function hasPersonHistory(personId: string, history: PersonHistory): boolean {
  return history.worklogs.some((worklog) => worklog.personId === personId || worklog.recorderId === personId) ||
    history.workItems.some((item) => item.ownerId === personId || Boolean(item.participantIds?.includes(personId)) ||
      Boolean(item.assignments?.some((assignment) => assignment.personId === personId)) ||
      Boolean(item.actions?.some((action) => action.ownerId === personId))) ||
    history.projects.some((project) => project.members?.some((member) => member.personId === personId)) ||
    history.meetings.some((meeting) => meeting.attendees?.includes(personId) || meeting.candidates?.some((candidate) => candidate.ownerId === personId)) ||
    history.milestones.some((milestone) => milestone.ownerId === personId) ||
    history.risks.some((risk) => risk.ownerId === personId) ||
    history.contracts.some((contract) => Boolean(contract.teams?.some((team) => team.leadId === personId || team.memberIds?.includes(personId)))) ||
    history.signals.some((signal) => signal.mentions?.includes(personId)) ||
    history.mentionTodos.some((todo) => todo.personId === personId);
}

export type PersonRemoval = 'protected' | 'archive' | 'delete';
export function personRemoval(personId: string, history: PersonHistory): PersonRemoval {
  if (personId === 'U-ME') return 'protected';
  return hasPersonHistory(personId, history) ? 'archive' : 'delete';
}

/** Apply archive/restore to the original object so open views retain its identity. */
export function setPersonArchived(person: Person, archived: boolean, date: string): boolean {
  if (archived && person.id === 'U-ME') return false;
  person.archived = archived;
  person.archivedAt = archived ? date : undefined;
  return true;
}
