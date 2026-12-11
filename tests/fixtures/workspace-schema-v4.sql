
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT NOT NULL PRIMARY KEY,
    applied_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS projects (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT,
  client TEXT,
  my_role TEXT,
  phase TEXT,
  progress REAL,
  health TEXT,
  pinned INTEGER CHECK(pinned IN (0,1)),
  color TEXT,
  root_path TEXT,
  budget_days REAL,
  used_days REAL,
  next_milestone TEXT,
  archived INTEGER CHECK(archived IN (0,1)),
  archived_at TEXT,
  created_by TEXT,
  source TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);
  CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position >= 0),
  person_id TEXT NOT NULL,
  role TEXT,
  since TEXT,
  PRIMARY KEY(project_id, position)
);
  CREATE INDEX IF NOT EXISTS idx_projects_archived_sort ON projects(archived, sort_order);
CREATE INDEX IF NOT EXISTS idx_project_members_person ON project_members(person_id);

  CREATE TABLE IF NOT EXISTS people (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL,
  short TEXT,
  title TEXT,
  dept TEXT,
  capacity_hours REAL,
  temporary INTEGER CHECK(temporary IN (0,1)),
  phone TEXT,
  email TEXT,
  company TEXT,
  notes TEXT,
  external INTEGER CHECK(external IN (0,1)),
  archived INTEGER CHECK(archived IN (0,1)),
  archived_at TEXT,
  created_by TEXT,
  source TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);
  CREATE TABLE IF NOT EXISTS person_tags (
  person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  tag_order INTEGER NOT NULL CHECK(tag_order >= 0),
  value TEXT NOT NULL,
  PRIMARY KEY(person_id, tag_order)
);
  CREATE INDEX IF NOT EXISTS idx_people_archived_sort ON people(archived, sort_order);
CREATE INDEX IF NOT EXISTS idx_person_tags_value ON person_tags(value);

  CREATE TABLE IF NOT EXISTS work_items (
  id TEXT NOT NULL PRIMARY KEY,
  sample_fixture_key TEXT,
  project_id TEXT,
  type TEXT,
  parent_id TEXT,
  title TEXT,
  title_mention_text TEXT,
  status TEXT,
  priority TEXT,
  owner_id TEXT,
  dev_stage TEXT,
  raised_at TEXT,
  raised_precision TEXT,
  due_date TEXT,
  planned_at TEXT,
  start_date TEXT,
  end_date TEXT,
  last_moved_at TEXT,
  non_worklog_moved_at TEXT,
  next_follow_up_at TEXT,
  status_updated_at TEXT,
  completed_at TEXT,
  waiting_on TEXT,
  next_action TEXT,
  review_at TEXT,
  attribution_mode TEXT,
  contract_id TEXT,
  contract_module_id TEXT,
  contract_scope TEXT,
  risk_note TEXT,
  bound_folder_path TEXT,
  expected_folder_path TEXT,
  summary TEXT,
  termination_reason TEXT,
  created_by TEXT,
  updated_by TEXT,
  source TEXT,
  quick_create_token TEXT,
  quick_capture_token TEXT,
  pinned INTEGER CHECK(pinned IN (0,1)),
  attribution_boundary INTEGER CHECK(attribution_boundary IN (0,1)),
  risk_flag INTEGER CHECK(risk_flag IN (0,1)),
  estimated_hours REAL,
  contract_ref_id TEXT,
  contract_ref_version TEXT,
  contract_ref_clause TEXT,
  recurrence_frequency TEXT,
  recurrence_start_date TEXT,
  recurrence_until TEXT,
  recurrence_show_on_calendar INTEGER CHECK(recurrence_show_on_calendar IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0
);CREATE TABLE IF NOT EXISTS work_item_related_projects (item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), project_id TEXT, PRIMARY KEY(item_id,position));
CREATE TABLE IF NOT EXISTS work_item_participants (item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), person_id TEXT, PRIMARY KEY(item_id,position));
CREATE TABLE IF NOT EXISTS work_item_links (item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), linked_item_id TEXT, PRIMARY KEY(item_id,position));
CREATE TABLE IF NOT EXISTS work_item_files (item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), file_id TEXT, PRIMARY KEY(item_id,position));
CREATE TABLE IF NOT EXISTS work_item_assignments (item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), assignment_id TEXT, person_id TEXT, task TEXT, status TEXT, due_date TEXT, updated_at TEXT, PRIMARY KEY(item_id,position));
CREATE TABLE IF NOT EXISTS work_item_sources (item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), type TEXT, ref_id TEXT, label TEXT, quote TEXT, PRIMARY KEY(item_id,position));
CREATE TABLE IF NOT EXISTS work_item_actions (item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), action_id TEXT, title TEXT, owner_id TEXT, done INTEGER CHECK(done IN (0,1)), PRIMARY KEY(item_id,position));
CREATE TABLE IF NOT EXISTS work_item_activities (item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), activity_id TEXT, date TEXT, actor TEXT, kind TEXT, text TEXT, worklog_id TEXT, recurring_occurrence_date TEXT, PRIMARY KEY(item_id,position));
CREATE TABLE IF NOT EXISTS work_item_recurring_completions (item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), completion_id TEXT, occurrence_date TEXT, completed_at TEXT, note TEXT, PRIMARY KEY(item_id,position));
CREATE TABLE IF NOT EXISTS work_item_activity_attachments (item_id TEXT NOT NULL, activity_position INTEGER NOT NULL, position INTEGER NOT NULL CHECK(position >= 0), file_id TEXT NOT NULL, PRIMARY KEY(item_id,activity_position,position), FOREIGN KEY(item_id,activity_position) REFERENCES work_item_activities(item_id,position) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS work_item_activity_mentions (item_id TEXT NOT NULL, activity_position INTEGER NOT NULL, position INTEGER NOT NULL CHECK(position >= 0), person_id TEXT NOT NULL, PRIMARY KEY(item_id,activity_position,position), FOREIGN KEY(item_id,activity_position) REFERENCES work_item_activities(item_id,position) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS idx_work_items_parent ON work_items(parent_id);
CREATE INDEX IF NOT EXISTS idx_work_items_project_status ON work_items(project_id,status);
CREATE INDEX IF NOT EXISTS idx_work_items_owner_due ON work_items(owner_id,due_date);
CREATE INDEX IF NOT EXISTS idx_work_items_contract_module ON work_items(contract_module_id);
CREATE INDEX IF NOT EXISTS idx_work_item_related_project ON work_item_related_projects(project_id,item_id);
CREATE INDEX IF NOT EXISTS idx_work_item_participant ON work_item_participants(person_id,item_id);
CREATE INDEX IF NOT EXISTS idx_work_item_activity_date ON work_item_activities(item_id,date);
CREATE INDEX IF NOT EXISTS idx_work_item_activity_worklog ON work_item_activities(worklog_id);
CREATE INDEX IF NOT EXISTS idx_work_item_file ON work_item_files(file_id,item_id);
CREATE TRIGGER IF NOT EXISTS work_items_type_insert_guard
BEFORE INSERT ON work_items
WHEN NEW.type IS NULL OR NEW.type NOT IN ('需求','任务')
BEGIN SELECT RAISE(ABORT, '事项类型只支持需求或任务'); END;
CREATE TRIGGER IF NOT EXISTS work_items_type_update_guard
BEFORE UPDATE OF type ON work_items
WHEN NEW.type IS NULL OR NEW.type NOT IN ('需求','任务')
BEGIN SELECT RAISE(ABORT, '事项类型只支持需求或任务'); END;
CREATE UNIQUE INDEX IF NOT EXISTS uidx_work_item_activity_identity ON work_item_activities(item_id,activity_id);
CREATE TRIGGER IF NOT EXISTS work_item_activity_id_insert_guard
BEFORE INSERT ON work_item_activities
WHEN NEW.activity_id IS NULL OR length(trim(NEW.activity_id)) = 0
BEGIN SELECT RAISE(ABORT, '推进记录缺少稳定 ID'); END;
CREATE TRIGGER IF NOT EXISTS work_item_activity_id_update_guard
BEFORE UPDATE OF activity_id ON work_item_activities
WHEN NEW.activity_id IS NULL OR length(trim(NEW.activity_id)) = 0
BEGIN SELECT RAISE(ABORT, '推进记录缺少稳定 ID'); END;;

  CREATE TABLE IF NOT EXISTS signals (id TEXT NOT NULL PRIMARY KEY, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT, project_id TEXT, raw TEXT, source_hint TEXT, ai_suggestion TEXT, quick_capture_token TEXT);CREATE TABLE IF NOT EXISTS signal_mentions (signal_id TEXT NOT NULL REFERENCES signals(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), person_id TEXT NOT NULL, PRIMARY KEY(signal_id,position));CREATE INDEX IF NOT EXISTS idx_signals_project_id_sort_order ON signals(project_id,sort_order);CREATE INDEX IF NOT EXISTS idx_signal_mentions_person_id ON signal_mentions(person_id);

  CREATE TABLE IF NOT EXISTS meetings (
  id TEXT NOT NULL PRIMARY KEY,
  sample_fixture_key TEXT,
  project_id TEXT,
  title TEXT,
  summary TEXT,
  date TEXT,
  series_id TEXT,
  occurrence_date TEXT,
  created_at TEXT,
  location TEXT,
  transcript_snippet TEXT,
  created_by TEXT,
  updated_by TEXT,
  source TEXT,
  quick_create_token TEXT,
  quick_capture_token TEXT,
  cancelled_occurrence INTEGER CHECK(cancelled_occurrence IN (0,1)),
  cancelled_series INTEGER CHECK(cancelled_series IN (0,1)),
  recurrence_frequency TEXT,
  recurrence_until TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);CREATE TABLE IF NOT EXISTS meeting_related_projects (meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), project_id TEXT, PRIMARY KEY(meeting_id,position));
CREATE TABLE IF NOT EXISTS meeting_attendees (meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), person_id TEXT, PRIMARY KEY(meeting_id,position));
CREATE TABLE IF NOT EXISTS meeting_media (meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), media_id TEXT, name TEXT, kind TEXT, path TEXT, size TEXT, PRIMARY KEY(meeting_id,position));
CREATE TABLE IF NOT EXISTS meeting_notes (meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), content_html TEXT, PRIMARY KEY(meeting_id,position));
CREATE TABLE IF NOT EXISTS meeting_chapters (meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), chapter_id TEXT, title TEXT, timestamp TEXT, summary TEXT, PRIMARY KEY(meeting_id,position));
CREATE TABLE IF NOT EXISTS meeting_candidates (meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), candidate_id TEXT, project_id TEXT, owner_id TEXT, text TEXT, target_item_id TEXT, deleted_target_item_title TEXT, mode TEXT, item_type TEXT, due_date TEXT, parent_id TEXT, contract_module_id TEXT, confirmed INTEGER CHECK(confirmed IN (0,1)), PRIMARY KEY(meeting_id,position));
CREATE TABLE IF NOT EXISTS meeting_recurrence_exceptions (meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), original_date TEXT NOT NULL, displayed_date TEXT, PRIMARY KEY(meeting_id,position), UNIQUE(meeting_id,original_date));
CREATE INDEX IF NOT EXISTS idx_meetings_project_date ON meetings(project_id,date);
CREATE INDEX IF NOT EXISTS idx_meetings_series_occurrence ON meetings(series_id,occurrence_date);
CREATE INDEX IF NOT EXISTS idx_meeting_attendee ON meeting_attendees(person_id,meeting_id);
CREATE INDEX IF NOT EXISTS idx_meeting_related_project ON meeting_related_projects(project_id,meeting_id);
CREATE INDEX IF NOT EXISTS idx_meeting_candidate_item ON meeting_candidates(target_item_id,meeting_id);
CREATE INDEX IF NOT EXISTS idx_meeting_exception_displayed ON meeting_recurrence_exceptions(displayed_date,meeting_id);;

  CREATE TABLE IF NOT EXISTS files (id TEXT NOT NULL PRIMARY KEY, project_id TEXT, folder TEXT, relative_path TEXT, name TEXT, size TEXT, sha256_prefix TEXT, updated_at TEXT, ext TEXT, status TEXT, acceptance_code TEXT, activity_id TEXT, work_item_dir TEXT, absolute_path TEXT, expected_path TEXT, detected_candidate TEXT, preview TEXT, size_bytes REAL, mtime_ms REAL, is_image INTEGER CHECK(is_image IN (0,1)), sort_order INTEGER NOT NULL DEFAULT 0);CREATE TABLE IF NOT EXISTS file_linked_items (file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position>=0), item_id TEXT NOT NULL, PRIMARY KEY(file_id,position));
CREATE INDEX IF NOT EXISTS idx_files_project_folder ON files(project_id,folder,sort_order);
CREATE INDEX IF NOT EXISTS idx_files_project_status ON files(project_id,status);
CREATE INDEX IF NOT EXISTS idx_files_absolute_path ON files(absolute_path);
CREATE INDEX IF NOT EXISTS idx_files_relative_path ON files(project_id,relative_path);
CREATE INDEX IF NOT EXISTS idx_file_linked_item ON file_linked_items(item_id,file_id);;

  CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY NOT NULL, project_id TEXT, direction TEXT, code TEXT, version TEXT, name TEXT,
  vendor TEXT, total_amount REAL, paid_amount REAL, sign_date TEXT, created_by TEXT, updated_by TEXT,
  source TEXT, sort_order INTEGER NOT NULL DEFAULT 0
);
  
CREATE TABLE IF NOT EXISTS contract_modules (
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  module_id TEXT NOT NULL, position INTEGER NOT NULL CHECK(position >= 0), parent_id TEXT, code TEXT NOT NULL,
  code_source TEXT, name TEXT NOT NULL, scope TEXT NOT NULL CHECK(scope IN ('in','out')),
  description TEXT, sort_order REAL, PRIMARY KEY(contract_id,module_id),
  FOREIGN KEY(contract_id,parent_id) REFERENCES contract_modules(contract_id,module_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS contract_clauses (
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0),
  clause_no TEXT, title TEXT, PRIMARY KEY(contract_id,position)
);
CREATE TABLE IF NOT EXISTS contract_clause_items (
  contract_id TEXT NOT NULL, clause_position INTEGER NOT NULL CHECK(clause_position >= 0), position INTEGER NOT NULL CHECK(position >= 0), item_id TEXT NOT NULL,
  PRIMARY KEY(contract_id,clause_position,position),
  FOREIGN KEY(contract_id,clause_position) REFERENCES contract_clauses(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS contract_teams (
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0),
  team_id TEXT, name TEXT, lead_id TEXT, scope TEXT, PRIMARY KEY(contract_id,position)
);
CREATE TABLE IF NOT EXISTS contract_team_members (
  contract_id TEXT NOT NULL, team_position INTEGER NOT NULL CHECK(team_position >= 0), position INTEGER NOT NULL CHECK(position >= 0), person_id TEXT NOT NULL,
  PRIMARY KEY(contract_id,team_position,position),
  FOREIGN KEY(contract_id,team_position) REFERENCES contract_teams(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS contract_installments (
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0),
  installment_id TEXT, name TEXT, team_name TEXT, amount REAL, status TEXT, PRIMARY KEY(contract_id,position)
);
CREATE TABLE IF NOT EXISTS installment_conditions (
  contract_id TEXT NOT NULL, installment_position INTEGER NOT NULL CHECK(installment_position >= 0), position INTEGER NOT NULL CHECK(position >= 0), text TEXT, met INTEGER CHECK(met IN (0,1)),
  PRIMARY KEY(contract_id,installment_position,position),
  FOREIGN KEY(contract_id,installment_position) REFERENCES contract_installments(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS installment_materials (
  contract_id TEXT NOT NULL, installment_position INTEGER NOT NULL CHECK(installment_position >= 0), kind TEXT NOT NULL CHECK(kind IN ('apply','extra')),
  position INTEGER NOT NULL CHECK(position >= 0), name TEXT, ready INTEGER CHECK(ready IN (0,1)), PRIMARY KEY(contract_id,installment_position,kind,position),
  FOREIGN KEY(contract_id,installment_position) REFERENCES contract_installments(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS contract_attachments (
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0),
  attachment_id TEXT, name TEXT, category TEXT, path TEXT, verified INTEGER CHECK(verified IN (0,1)), added_at TEXT, PRIMARY KEY(contract_id,position)
);
CREATE TABLE IF NOT EXISTS installment_attachments (
  contract_id TEXT NOT NULL, installment_position INTEGER NOT NULL CHECK(installment_position >= 0), position INTEGER NOT NULL CHECK(position >= 0),
  attachment_id TEXT, name TEXT, category TEXT, path TEXT, verified INTEGER CHECK(verified IN (0,1)), added_at TEXT,
  PRIMARY KEY(contract_id,installment_position,position),
  FOREIGN KEY(contract_id,installment_position) REFERENCES contract_installments(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS installment_payments (
  contract_id TEXT NOT NULL, installment_position INTEGER NOT NULL CHECK(installment_position >= 0), position INTEGER NOT NULL CHECK(position >= 0),
  date TEXT, amount REAL, channel TEXT, note TEXT, PRIMARY KEY(contract_id,installment_position,position),
  FOREIGN KEY(contract_id,installment_position) REFERENCES contract_installments(contract_id,position) ON DELETE CASCADE
);

  
CREATE INDEX IF NOT EXISTS idx_contracts_project ON contracts(project_id,sort_order);
CREATE INDEX IF NOT EXISTS idx_contract_modules_parent ON contract_modules(contract_id,parent_id,position);
CREATE UNIQUE INDEX IF NOT EXISTS uidx_contract_modules_id ON contract_modules(module_id);
CREATE INDEX IF NOT EXISTS idx_contract_team_members_person ON contract_team_members(person_id);
CREATE INDEX IF NOT EXISTS idx_contract_clause_items_item ON contract_clause_items(item_id);

  CREATE TABLE IF NOT EXISTS worklogs (
  id TEXT NOT NULL PRIMARY KEY,
  date TEXT,
  person_id TEXT,
  project_id TEXT,
  item_id TEXT,
  hours REAL,
  note TEXT,
  sample_fixture_key TEXT,
  recorder_id TEXT,
  item_title TEXT,
  recurring_occurrence_date TEXT,
  meeting_id TEXT,
  meeting_occurrence_date TEXT,
  meeting_actual_date TEXT,
  meeting_title TEXT,
  attribution_mode TEXT,
  contract_id TEXT,
  contract_module_id TEXT,
  contract_scope TEXT,
  work_category TEXT,
  entry_type TEXT,
  sync_to_item_progress INTEGER CHECK(sync_to_item_progress IN (0, 1)),
  created_by TEXT,
  updated_by TEXT,
  source TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);
  CREATE INDEX IF NOT EXISTS idx_worklogs_person_date ON worklogs(person_id, date);
  CREATE INDEX IF NOT EXISTS idx_worklogs_project_date ON worklogs(project_id, date);
  CREATE INDEX IF NOT EXISTS idx_worklogs_item_date ON worklogs(item_id, date);
  CREATE INDEX IF NOT EXISTS idx_worklogs_meeting_date ON worklogs(meeting_id, date);
  CREATE INDEX IF NOT EXISTS idx_worklogs_module_date ON worklogs(contract_module_id, date);

  CREATE TABLE IF NOT EXISTS report_snapshots (id TEXT NOT NULL PRIMARY KEY, sort_order INTEGER NOT NULL DEFAULT 0, kind TEXT, period TEXT, created_at TEXT, summary TEXT, markdown TEXT, report_kind TEXT, report_title TEXT, report_content_html TEXT, report_updated_at TEXT, report_created_by TEXT, report_updated_by TEXT, report_source TEXT, total_hours REAL, total_days REAL, hours_per_day REAL, reference_remap_warning INTEGER CHECK(reference_remap_warning IN (0,1)), report_pinned INTEGER CHECK(report_pinned IN (0,1)), is_free_report INTEGER CHECK(is_free_report IN (0,1)), entries_json TEXT, reference_ids_json TEXT, report_project_id TEXT);CREATE TABLE IF NOT EXISTS report_tags (report_id TEXT NOT NULL REFERENCES report_snapshots(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), tag TEXT NOT NULL, PRIMARY KEY(report_id,position));CREATE INDEX IF NOT EXISTS idx_report_snapshots_period_sort_order ON report_snapshots(period,sort_order);CREATE INDEX IF NOT EXISTS idx_report_snapshots_report_project_id_report_updated_at ON report_snapshots(report_project_id,report_updated_at);CREATE INDEX IF NOT EXISTS idx_report_tags_tag ON report_tags(tag);

  CREATE TABLE IF NOT EXISTS notifications (id TEXT NOT NULL PRIMARY KEY, sort_order INTEGER NOT NULL DEFAULT 0, message TEXT, level TEXT, timestamp TEXT, read INTEGER CHECK(read IN (0,1)));CREATE INDEX IF NOT EXISTS idx_notifications_read_timestamp ON notifications(read,timestamp);

  CREATE TABLE IF NOT EXISTS notes (id TEXT NOT NULL PRIMARY KEY, sort_order INTEGER NOT NULL DEFAULT 0, title TEXT, project_id TEXT, content_html TEXT, created_at TEXT, updated_at TEXT, created_by TEXT, updated_by TEXT, source TEXT, pinned INTEGER CHECK(pinned IN (0,1)));CREATE TABLE IF NOT EXISTS note_tags (note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), tag TEXT NOT NULL, PRIMARY KEY(note_id,position));CREATE TABLE IF NOT EXISTS note_meetings (note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), meeting_id TEXT NOT NULL, PRIMARY KEY(note_id,position));CREATE TABLE IF NOT EXISTS note_items (note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), item_id TEXT NOT NULL, PRIMARY KEY(note_id,position));CREATE INDEX IF NOT EXISTS idx_notes_project_id_updated_at ON notes(project_id,updated_at);CREATE INDEX IF NOT EXISTS idx_notes_pinned_sort_order ON notes(pinned,sort_order);CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag);CREATE INDEX IF NOT EXISTS idx_note_meetings_meeting_id ON note_meetings(meeting_id);CREATE INDEX IF NOT EXISTS idx_note_items_item_id ON note_items(item_id);

  CREATE TABLE IF NOT EXISTS note_media (
  id TEXT PRIMARY KEY,
  note_id TEXT,
  report_id TEXT,
  project_id TEXT NOT NULL DEFAULT '',
  relative_path TEXT NOT NULL,
  root_snapshot TEXT NOT NULL,
  original_name TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK ((note_id IS NOT NULL AND report_id IS NULL) OR (note_id IS NULL AND report_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_note_media_note ON note_media(note_id);
CREATE INDEX IF NOT EXISTS idx_note_media_report ON note_media(report_id);
CREATE INDEX IF NOT EXISTS idx_note_media_project ON note_media(project_id);;

  CREATE TABLE IF NOT EXISTS milestones (id TEXT NOT NULL PRIMARY KEY, sample_fixture_key TEXT, project_id TEXT, contract_id TEXT, contract_module_id TEXT, phase TEXT, title TEXT, target_date TEXT, completed_date TEXT, status TEXT, owner_id TEXT, deliverables TEXT, note TEXT, created_by TEXT, updated_by TEXT, source TEXT, sort_order INTEGER NOT NULL DEFAULT 0);CREATE TABLE IF NOT EXISTS milestone_files (milestone_id TEXT NOT NULL REFERENCES milestones(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position>=0), file_id TEXT NOT NULL, PRIMARY KEY(milestone_id,position));
CREATE INDEX IF NOT EXISTS idx_milestones_project_date ON milestones(project_id,target_date);
CREATE INDEX IF NOT EXISTS idx_milestones_contract_module_date ON milestones(contract_id,contract_module_id,target_date);
CREATE INDEX IF NOT EXISTS idx_milestones_owner ON milestones(owner_id,target_date);
CREATE INDEX IF NOT EXISTS idx_milestone_files_file ON milestone_files(file_id,milestone_id);;

  CREATE TABLE IF NOT EXISTS risks (id TEXT NOT NULL PRIMARY KEY, sort_order INTEGER NOT NULL DEFAULT 0, project_id TEXT, kind TEXT, title TEXT, level TEXT, probability TEXT, status TEXT, owner_id TEXT, linked_item_id TEXT, mitigation TEXT, due_date TEXT, created_at TEXT, updated_at TEXT, created_by TEXT, updated_by TEXT, source TEXT);CREATE INDEX IF NOT EXISTS idx_risks_project_id_status ON risks(project_id,status);CREATE INDEX IF NOT EXISTS idx_risks_linked_item_id ON risks(linked_item_id);


  CREATE VIRTUAL TABLE IF NOT EXISTS workspace_fts USING fts5(
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  project_id UNINDEXED,
  title,
  body,
  tokenize = 'unicode61'
);

  INSERT OR IGNORE INTO schema_migrations(name, applied_at)
  VALUES ('workspace_schema_v2', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
         ('workspace_schema_v3', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
         ('workspace_schema_v4', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
