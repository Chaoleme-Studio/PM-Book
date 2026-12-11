import { computed } from 'vue';
import type { usePmBookStore } from '@/stores/pmbook';
import { isPlannedWorklog } from '@/utils/itemActivity';
import { isRecurringTaskEnded } from '@/utils/recurringTasks';
import { isDateInWeek } from '@/utils/week';
import type { MentionTodo, Person, Project, WorkItem, Worklog } from '@/types/pmbook';

/** Person-specific projections used by the shared inspector drawer. */
export function usePersonInspector(store: ReturnType<typeof usePmBookStore>) {
  const activePerson = computed<Person | null>(() => {
    if (store.inspector?.type !== 'person') return null;
    return store.people.find((person) => person.id === store.inspector?.id) ?? null;
  });

  const personMentionTodos = computed<MentionTodo[]>(() => {
    const person = activePerson.value;
    return person ? store.mentionTodos.filter((todo) => todo.personId === person.id) : [];
  });

  const personMemberships = computed(() => {
    const person = activePerson.value;
    if (!person) return [];
    return store.projects
      .map((project) => {
        const member = project.members.find((entry) => entry.personId === person.id);
        return member ? { project, role: member.role, since: member.since } : null;
      })
      .filter((entry): entry is { project: Project; role: string; since: string } => entry !== null);
  });

  const personOwnedItems = computed<WorkItem[]>(() => {
    const person = activePerson.value;
    if (!person) return [];
    return store.workItems.filter((item) =>
      item.ownerId === person.id ||
      Boolean(item.participantIds?.includes(person.id)) ||
      Boolean(item.assignments?.some((assignment) => assignment.personId === person.id)) ||
      item.actions.some((action) => action.ownerId === person.id)
    );
  });

  const personActiveItemCount = computed<number>(() => {
    const person = activePerson.value;
    if (!person) return 0;
    return personOwnedItems.value.filter((item) => {
      if (item.recurrence
        ? isRecurringTaskEnded(item.recurrence, store.currentDate)
        : (item.status === '已完成' || item.status === '已终止')) return false;
      return item.ownerId === person.id ||
        Boolean(item.participantIds?.includes(person.id)) ||
        Boolean(item.assignments?.some((assignment) => assignment.personId === person.id)) ||
        item.actions.some((action) => action.ownerId === person.id && !action.done);
    }).length;
  });

  const personWorklogs = computed<Worklog[]>(() => {
    const person = activePerson.value;
    return person ? store.worklogs.filter((log) => log.personId === person.id) : [];
  });

  const personTotalHours = computed<number>(() =>
    personWorklogs.value.filter((log) => !isPlannedWorklog(log)).reduce((sum, log) => sum + (log.hours ?? 0), 0)
  );

  const personWeekHours = computed<number>(() =>
    personWorklogs.value
      .filter((log) => isDateInWeek(log.date, store.currentDate) && !isPlannedWorklog(log))
      .reduce((sum, log) => sum + (log.hours ?? 0), 0)
  );

  const personWeekPlannedHours = computed<number>(() =>
    personWorklogs.value
      .filter((log) => isDateInWeek(log.date, store.currentDate) && isPlannedWorklog(log))
      .reduce((sum, log) => sum + (log.hours ?? 0), 0)
  );

  function isCurrentWeekWorklog(date: string): boolean {
    return isDateInWeek(date, store.currentDate);
  }

  return {
    activePerson,
    personMentionTodos,
    personMemberships,
    personOwnedItems,
    personActiveItemCount,
    personWorklogs,
    personTotalHours,
    personWeekHours,
    personWeekPlannedHours,
    isCurrentWeekWorklog,
  };
}
