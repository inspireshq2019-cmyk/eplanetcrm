-- Birthday emails: each morning (Dhaka time) the CRM emails a birthday card to students whose birthday is today,
-- from the connected admissions mailbox. One email per student per year; students can opt out.
alter table contacts add column greetings_opt_out_at timestamptz;   -- set when the student (or staff for them) stops birthday emails

create table birthday_emails (
  id          bigserial primary key,
  contact_id  uuid not null references contacts(id) on delete cascade,
  year        integer not null,
  status      text not null check (status in ('sending','sent','failed')),
  to_email    text,
  message_id  text,
  detail      text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (contact_id, year)
);
create index birthday_emails_recent_idx on birthday_emails(created_at desc);
create index contacts_birthday_idx on contacts((extract(month from dob)), (extract(day from dob))) where dob is not null;
