-- The planned Pro features shown on /ideas. Safe to run again (fixed ids, INSERT OR IGNORE).
INSERT OR IGNORE INTO ideas (id, title, detail, status) VALUES
  (1, 'Run a workflow over many rows, unattended', 'Feed a CSV or JSON list and come back to a report of what finished and what needs you.', 'planned'),
  (2, 'Background runs', 'Start a batch and keep using Chrome; a one-line status and a notification when it ends.', 'planned'),
  (3, 'Run history and reports', 'Every run kept with its steps, timings and failures, exportable.', 'planned'),
  (4, 'Scheduled runs', 'Run a saved workflow every morning or every hour, without an agent.', 'planned'),
  (5, 'Workflow export and sharing', 'Send a recorded workflow to a teammate, without refs or values.', 'planned'),
  (6, 'Allowed and blocked site lists', 'Decide which sites an agent may act on, per profile.', 'planned'),
  (7, 'macOS support', 'The same extension and companion on a Mac.', 'planned');
