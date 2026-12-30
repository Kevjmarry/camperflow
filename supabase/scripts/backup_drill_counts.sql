-- Backup restore drill (docs/backup-restore-drill.md): read-only row counts, run on live and on the
-- restored copy and compare. Changes nothing.
select 'companies' as table_name, count(*) as rows from public.companies
union all select 'company_settings', count(*) from public.company_settings
union all select 'staff_profiles', count(*) from public.staff_profiles
union all select 'vehicles', count(*) from public.vehicles
union all select 'customers', count(*) from public.customers
union all select 'bookings', count(*) from public.bookings
union all select 'booking_payments', count(*) from public.booking_payments
union all select 'booking_requests', count(*) from public.booking_requests
union all select 'booking_renters', count(*) from public.booking_renters
union all select 'checklist_instances', count(*) from public.checklist_instances
union all select 'checklist_instance_items', count(*) from public.checklist_instance_items
union all select 'storage objects (file list only)', count(*) from storage.objects
union all select 'newest booking (epoch seconds)', coalesce(extract(epoch from max(created_at))::bigint, 0) from public.bookings
order by 1;
