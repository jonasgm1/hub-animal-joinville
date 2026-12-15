-- Dates found in sources that still need confirmation ("a confirmar"). Each run replaces a source's rows.
CREATE TABLE leads(id TEXT PRIMARY KEY,source_id TEXT NOT NULL REFERENCES sources(id),url TEXT NOT NULL,day TEXT NOT NULL,title TEXT NOT NULL,place TEXT,observed_at TEXT NOT NULL);
CREATE INDEX leads_by_day ON leads(day);
