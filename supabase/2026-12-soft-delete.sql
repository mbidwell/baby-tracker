-- Soft delete for events (release 25). Additive only: nothing is dropped or removed.
-- Deleting an entry in the app now sets deleted_at instead of removing the row, so it can always be recovered.
-- The app hides rows where deleted_at is set.
alter table public.events add column if not exists deleted_at timestamptz;

-- To recover an entry later (example, by id):
--   update public.events set deleted_at = null where id = '<id>';
