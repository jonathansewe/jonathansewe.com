// Supabase project for SEWE AI accounts. Both values are public by design: the anon key only lets a
// browser do what the row-level security rules in supabase/schema.sql allow (each user: own rows only).
// Never put the service_role / secret key or the database password here.
export const SUPABASE_URL = '';       // e.g. https://abcdefghijkl.supabase.co
export const SUPABASE_ANON_KEY = '';  // Project Settings -> API -> anon / publishable key
