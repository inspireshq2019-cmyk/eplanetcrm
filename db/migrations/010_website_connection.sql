-- The Eplanet WordPress site: sends free assessment and counselling requests as leads, and downloads the course list each night.
alter table lead_sources drop constraint if exists lead_sources_kind_check;
alter table lead_sources add constraint lead_sources_kind_check check (kind in ('facebook','google','website'));
alter table lead_sources add column if not exists last_sync_at timestamptz;   -- website: last course list download

-- Course details the website's free assessment uses to suggest courses.
alter table courses add column if not exists pte text;
alter table courses add column if not exists toefl_ibt text;
alter table courses add column if not exists ielts_min_band text;
alter table courses add column if not exists min_qualification text;
alter table courses add column if not exists scholarship boolean;
alter table courses add column if not exists details_loaded boolean not null default false;  -- false until the catalogue load fills the columns above
