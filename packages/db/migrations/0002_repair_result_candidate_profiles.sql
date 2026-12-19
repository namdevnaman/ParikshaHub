-- Restore authoritative identity for candidates whose confirmation previously
-- failed because an optional phone was null. Keep the recorded shift and all
-- published result entries intact.
UPDATE result.candidate_profiles AS p
SET name = c.full_name, dob = c.dob, phone = c.phone, updated_at = now()
FROM application.candidates AS c
WHERE p.candidate_id = c.id
  AND (p.name, p.dob, p.phone) IS DISTINCT FROM (c.full_name, c.dob, c.phone);
--> statement-breakpoint
INSERT INTO result.candidate_profiles (candidate_id, application_id, name, dob, phone)
SELECT DISTINCT ON (c.id) c.id, a.id, c.full_name, c.dob, c.phone
FROM application.candidates AS c
JOIN application.applications AS a ON a.candidate_id = c.id
WHERE a.status IN ('CONFIRMED', 'ALLOCATED')
ORDER BY c.id, a.updated_at DESC, a.id
ON CONFLICT (candidate_id) DO NOTHING;
