-- Add labels to the existing dataset without guessing labels for older clips.
-- Repeated clips of the same physical spoke intentionally share a label.
begin;

alter table public.recordings
  add column if not exists spoke_label text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.recordings'::regclass
      and conname = 'recordings_spoke_label_matches_wheel'
  ) then
    alter table public.recordings
      add constraint recordings_spoke_label_matches_wheel check (
        spoke_label is null
        or (wheel_type = 'front' and spoke_label ~ '^F[LR]-(0[1-9]|10)$')
        or (wheel_type = 'rear' and spoke_label ~ '^B[LR]-(0[1-9]|1[0-6])$')
      );
  end if;
end;
$$;

notify pgrst, 'reload schema';

commit;
