-- Sample members for local development. Safe to run more than once.

INSERT INTO members (id, name, email) VALUES
    ('00000000-0000-4000-8000-000000000001', 'Asha',  'asha@example.com'),
    ('00000000-0000-4000-8000-000000000002', 'Ravi',  'ravi@example.com'),
    ('00000000-0000-4000-8000-000000000003', 'Meera', 'meera@example.com'),
    ('00000000-0000-4000-8000-000000000004', 'Kabir', 'kabir@example.com'),
    ('00000000-0000-4000-8000-000000000005', 'Isha',  'isha@example.com')
ON CONFLICT DO NOTHING;

-- Asha is the platform admin.
INSERT INTO member_roles (member_id, role_id)
SELECT '00000000-0000-4000-8000-000000000001', id FROM roles WHERE code = 'admin'
ON CONFLICT DO NOTHING;
