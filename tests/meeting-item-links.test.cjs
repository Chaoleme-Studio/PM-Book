'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { meetingItemScope, meetingOccurrenceKey, linkedMeetingsForItems, isMeetingCandidateUnresolved } = require('../packages/core/src/meetingItemLinks.ts');

const item = (id, parentId, sources = []) => ({ id, parentId, sources });
const meeting = (id, date, candidates = [], extra = {}) => ({ id, date, candidates, ...extra });

test('requirements include descendants, meeting evidence is deduplicated, and notes never imply links', () => {
  const items = [
    item('REQ', null),
    item('CHILD', 'REQ', [
      { type: '会议原文', refId: 'M1', label: '会议一', quote: '讨论需求' },
      { type: '会议关联', refId: 'M1', label: '会议一', quote: '' },
    ]),
    item('GRAND', 'CHILD', [{ type: '会议关联', refId: 'M2', label: '会议二', quote: '' }]),
    item('OTHER', null),
  ];
  const meetings = [
    meeting('M1', '2026-12-01', [{ confirmed: true, targetItemId: 'CHILD' }, { confirmed: true, targetItemId: 'CHILD' }]),
    meeting('M2', '2026-12-02'),
    meeting('M3', '2026-12-03', [{ confirmed: false, targetItemId: 'OTHER' }]),
  ];
  assert.deepEqual([...meetingItemScope(items, 'REQ', true)], ['REQ', 'CHILD', 'GRAND']);
  assert.deepEqual(linkedMeetingsForItems(meetings, items, meetingItemScope(items, 'REQ', false)), []);
  const links = linkedMeetingsForItems(meetings, items, meetingItemScope(items, 'REQ', true));
  assert.deepEqual(links.map((entry) => entry.meeting.id), ['M2', 'M1']);
  assert.deepEqual(new Set(links.find((entry) => entry.meeting.id === 'M1').evidence.map((entry) => entry.kind)),
    new Set(['manual', 'source', 'action']));
  assert.equal(linkedMeetingsForItems(meetings, items, new Set(['OTHER'])).length, 0);
});

test('recurring occurrences keep their original date identity after moving', () => {
  const series = meeting('SERIES', '2026-12-04', [], { recurrence: { frequency: 'weekly' } });
  const first = meeting('FIRST', '2026-12-05', [], { seriesId: 'SERIES', occurrenceDate: '2026-12-04' });
  const second = meeting('SECOND', '2026-12-05', [], { seriesId: 'SERIES', occurrenceDate: '2026-12-11' });
  const items = [item('I', null, [
    { type: '会议关联', refId: 'SERIES', label: '周会', quote: '' },
    { type: '会议原文', refId: 'FIRST', label: '周会', quote: '第一场' },
    { type: '会议关联', refId: 'SECOND', label: '周会', quote: '' },
  ])];
  assert.equal(meetingOccurrenceKey(series), meetingOccurrenceKey(first));
  assert.notEqual(meetingOccurrenceKey(first), meetingOccurrenceKey(second));
  const links = linkedMeetingsForItems([series, first, second], items);
  assert.equal(links.length, 2);
  assert.ok(links.some((entry) => entry.meeting.id === 'FIRST'), 'prefer the real occurrence over its series');
  assert.ok(links.some((entry) => entry.meeting.id === 'SECOND'));
});

test('hierarchy scope survives accidental cycles and ignores missing deleted meetings', () => {
  const items = [item('A', 'B', [{ type: '会议关联', refId: 'MISSING', label: '已删除会议', quote: '' }]), item('B', 'A')];
  assert.deepEqual([...meetingItemScope(items, 'A', true)], ['A', 'B']);
  assert.deepEqual(linkedMeetingsForItems([], items), []);
});

test('unresolved candidates follow target deletion, state and recurring end-date semantics', () => {
  const today = '2026-12-11';
  assert.equal(isMeetingCandidateUnresolved({ confirmed: false, targetItemId: '', deletedTargetItemTitle: '旧事项' }, undefined, today), false);
  assert.equal(isMeetingCandidateUnresolved({ confirmed: true, targetItemId: 'MISSING' }, undefined, today), true);
  assert.equal(isMeetingCandidateUnresolved({ confirmed: false, targetItemId: '' }, undefined, today), true);
  assert.equal(isMeetingCandidateUnresolved({ confirmed: true, targetItemId: 'I' }, { id: 'I', status: '已完成' }, today), false);
  assert.equal(isMeetingCandidateUnresolved({ confirmed: true, targetItemId: 'I' }, { id: 'I', status: '已终止' }, today), false);
  assert.equal(isMeetingCandidateUnresolved({ confirmed: true, targetItemId: 'I' }, { id: 'I', status: '进行中' }, today), true);
  const recurring = (until) => ({ id: 'I', status: '进行中', recurrence: { frequency: 'weekly', startDate: '2020-01-01', until } });
  const candidate = { confirmed: true, targetItemId: 'I' };
  assert.equal(isMeetingCandidateUnresolved(candidate, recurring('2026-12-10'), today), false);
  assert.equal(isMeetingCandidateUnresolved(candidate, recurring(today), today), true);
  assert.equal(isMeetingCandidateUnresolved(candidate, recurring('2026-12-12'), today), true);
});
