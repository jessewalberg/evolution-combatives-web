// The name typed at sign-up reaches profiles.full_name (docs/sign-up-name.md).
// Runs on a throwaway local PostgreSQL that this script starts and stops itself; it never reaches Supabase.
//
//   bun scripts/check-signup-name.mjs --pg-bin <dir with initdb, pg_ctl, postgres> --port <n> --work-dir <dir>
//       [--migrations <dir>]   default: this checkout's supabase/migrations
//       [--psql <path>]        default: psql on PATH
//
// One cluster, two databases, each given a stand-in for what Supabase has before the first migration
// (API roles, an auth schema owned by supabase_auth_admin, a minimal auth.users):
//   base: every migration in the directory except 20261205000000_signup_keeps_full_name.sql;
//   head: the same, then that file when the directory has it.
// Accounts for the backfill are created before that file is applied. Auth writes run as
// supabase_auth_admin, as Supabase Auth makes them; a member's Edit Profile runs as authenticated under RLS.
// On a tree without the file (main), head equals base and every name case fails.
// It cannot see the hosted schema or Supabase Auth's own internals.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

const NEW_FILE = '20261205000000_signup_keeps_full_name.sql'

const args = Object.fromEntries(
    process.argv.slice(2).reduce((pairs, value, i, all) => (i % 2 === 0 ? [...pairs, [value.replace(/^--/, ''), all[i + 1]]] : pairs), []),
)
for (const required of ['pg-bin', 'port', 'work-dir']) {
    if (!args[required]) throw new Error(`missing --${required}`)
}
const pgBin = resolve(args['pg-bin'])
const port = String(Number(args.port))
const migrationsDir = resolve(args.migrations ?? join(import.meta.dirname, '..', 'supabase', 'migrations'))
const psqlPath = args.psql ?? 'psql'
mkdirSync(resolve(args['work-dir']), { recursive: true })
const work = mkdtempSync(join(resolve(args['work-dir']), 'signup-name-'))
const data = join(work, 'data')

const failures = []
const check = (name, ok, detail = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
    if (!ok) failures.push(name)
}

const run = (command, argv, options = {}) => {
    const result = spawnSync(command, argv, { encoding: 'utf8', ...options })
    if (result.error) throw result.error
    return result
}

const psqlEnv = { PATH: process.env.PATH ?? '/usr/bin', PGHOST: '127.0.0.1', PGPORT: port, PGUSER: 'postgres', PGCONNECT_TIMEOUT: '5' }

// Runs SQL from stdin in one transaction; returns { ok, out, err }.
const sql = (db, text) => {
    const result = run(psqlPath, ['-X', '-q', '-A', '-t', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '-d', db], {
        input: text,
        env: psqlEnv,
    })
    return { ok: result.status === 0, out: result.stdout.trim(), err: result.stderr.trim() }
}
const mustSql = (db, text, what) => {
    const result = sql(db, text)
    if (!result.ok) throw new Error(`${what} failed in ${db}: ${result.err}`)
    return result
}
const json = (db, text) => {
    const lines = mustSql(db, text, 'query').out.split('\n').filter(Boolean)
    return JSON.parse(lines.at(-1))
}
const lit = (value) => `'${String(value).replaceAll("'", "''")}'`

// The schema dump names Supabase-only extensions and the Stripe wrapper's handler; plain PostgreSQL has neither,
// and nothing about profiles or auth.users uses them (the ec-web #64 harness drops the same lines).
const SUPABASE_ONLY = /^CREATE EXTENSION IF NOT EXISTS "(pg_net|pg_graphql|supabase_vault|wrappers)".*$/gm
const FDW_HANDLER = / HANDLER "extensions"\."stripe_fdw_handler" VALIDATOR "extensions"\."stripe_fdw_validator"/
const migrationText = (file) => {
    let text = readFileSync(join(migrationsDir, file), 'utf8')
    if (file.endsWith('_remote_schema.sql')) {
        const before = text
        text = text.replace(SUPABASE_ONLY, '-- (check) Supabase-only extension skipped').replace(FDW_HANDLER, '')
        if (text === before) throw new Error('remote schema dump changed shape; update check-signup-name.mjs')
    }
    return text
}

const CLUSTER_ROLES = `
CREATE ROLE supabase_admin SUPERUSER NOLOGIN;
CREATE ROLE supabase_auth_admin NOLOGIN NOINHERIT;
CREATE ROLE anon NOLOGIN NOINHERIT;
CREATE ROLE authenticated NOLOGIN NOINHERIT;
CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;
`

const BOOTSTRAP = `
CREATE PUBLICATION supabase_realtime;
CREATE SCHEMA extensions;
CREATE SCHEMA graphql;
CREATE SCHEMA vault;
GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;

CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role, postgres;
CREATE TABLE auth.users (
    id uuid PRIMARY KEY,
    email text,
    raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
    raw_app_meta_data jsonb DEFAULT '{}'::jsonb,
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),
    email_confirmed_at timestamptz,
    last_sign_in_at timestamptz
);
ALTER TABLE auth.users OWNER TO supabase_auth_admin;

CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        nullif(current_setting('request.jwt.claim.sub', true), ''),
        (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    )::uuid
$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        nullif(current_setting('request.jwt.claim.role', true), ''),
        (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
    )::text
$$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        nullif(current_setting('request.jwt.claim', true), ''),
        nullif(current_setting('request.jwt.claims', true), '')
    )::jsonb
$$;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role(), auth.jwt() TO anon, authenticated, service_role;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
`

// Auth writes as Supabase Auth makes them: as supabase_auth_admin, the owner of auth.users.
const authInsert = (db, id, meta) =>
    sql(db, `SET ROLE supabase_auth_admin;
INSERT INTO auth.users (id, email, raw_user_meta_data, raw_app_meta_data)
VALUES (${lit(id)}, ${lit(`${id}@example.invalid`)}, ${lit(JSON.stringify(meta))}::jsonb, '{"provider":"email"}'::jsonb);`)
const authUpdateMeta = (db, id, meta) =>
    sql(db, `SET ROLE supabase_auth_admin;
UPDATE auth.users SET raw_user_meta_data = raw_user_meta_data || ${lit(JSON.stringify(meta))}::jsonb, updated_at = now()
WHERE id = ${lit(id)};`)
// A member's own Edit Profile save, under RLS (ec-mobile updateProfile: full_name, updated_at).
const memberSetsName = (db, id, name) =>
    mustSql(db, `SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', ${lit(JSON.stringify({ sub: id, role: 'authenticated' }))}, true);
UPDATE public.profiles SET full_name = ${lit(name)}, updated_at = now() WHERE id = ${lit(id)};`, 'member edit')

const profiles = (db) => json(db, `SELECT coalesce(json_object_agg(p.id, to_jsonb(p)), '{}') FROM public.profiles p;`)
const timestampColumns = (db) =>
    json(db, `SELECT json_agg(column_name) FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'profiles' AND data_type LIKE 'timestamp%';`)
const without = (row, keys) => Object.fromEntries(Object.entries(row ?? {}).filter(([key]) => !keys.includes(key)))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const show = (value) => (value === null || value === undefined ? 'NULL' : JSON.stringify(value.length > 24 ? `${value.slice(0, 12)}…(${value.length})` : value))

let n = 0
const uuid = (group) => `${group}0000000-0000-4000-8000-${String(++n).padStart(12, '0')}`

const NEW_ACCOUNTS = [
    ['"Pat Lee"', { full_name: 'Pat Lee' }, 'Pat Lee'],
    ['"  Pat  " is trimmed', { full_name: '  Pat  ' }, 'Pat'],
    ['tab and line break trimmed', { full_name: '\tPat Lee\n' }, 'Pat Lee'],
    ['blank name', { full_name: '   ' }, null],
    ['empty name', { full_name: '' }, null],
    ['missing name', {}, null],
    ['JSON null name', { full_name: null }, null],
    ['number name', { full_name: 42 }, null],
    ['object name', { full_name: { first: 'Pat' } }, null],
    ['150-character name capped at 100', { full_name: 'A'.repeat(150) }, 'A'.repeat(100)],
    ['cut that ends in a space drops it', { full_name: `${'x'.repeat(99)} ${'y'.repeat(10)}` }, 'x'.repeat(99)],
    ['120 accented letters capped at 100 characters', { full_name: 'é'.repeat(120) }, 'é'.repeat(100)],
    ['mobile OTP metadata with another key', { full_name: 'Sam Roe', source: 'mobile' }, 'Sam Roe'],
].map(([label, meta, expected]) => ({ id: uuid('a'), label, meta, expected }))

// Accounts that exist before the migration; the backfill sees them.
const BACKFILL = [
    ['blank (NULL) profile, metadata name: filled', { full_name: 'Back Fill' }, null, 'Back Fill'],
    ['empty profile name, padded metadata: filled trimmed', { full_name: '  Spaced  ' }, '', 'Spaced'],
    ['whitespace profile name, metadata name: filled', { full_name: 'White Space' }, '   ', 'White Space'],
    ['long metadata name: filled capped', { full_name: 'B'.repeat(130) }, null, 'B'.repeat(100)],
    ['named profile keeps its name', { full_name: 'Meta Name' }, 'Kept Name', 'Kept Name'],
    ['no metadata name: NULL stays', {}, null, null],
    ['number metadata name: blank stays', { full_name: 7 }, '  ', '  '],
    ['blank metadata name: NULL stays', { full_name: '  ' }, null, null],
].map(([label, meta, profileName, expected]) => ({ id: uuid('b'), label, meta, profileName, expected }))

const LATE = [
    ['no name at creation, name by updateUser: filled', {}, undefined, { full_name: 'Late Name' }, 'Late Name'],
    ['whitespace profile name, name by updateUser: filled', {}, '  ', { full_name: 'Blank Fill' }, 'Blank Fill'],
    ['Edit Profile name kept over a later metadata name', { full_name: 'Pat Lee' }, 'Own Choice', { full_name: 'Other Name' }, 'Own Choice'],
    ['sign-up name kept over a later metadata name', { full_name: 'First Name' }, undefined, { full_name: 'Second Name' }, 'First Name'],
    ['OTP completion resends the same name', { full_name: 'Sam Roe' }, undefined, { full_name: 'Sam Roe' }, 'Sam Roe'],
    ['blank name by updateUser: NULL stays', {}, undefined, { full_name: '   ' }, null],
    ['number name by updateUser: NULL stays', {}, undefined, { full_name: 9 }, null],
    ['long name by updateUser: filled capped', {}, undefined, { full_name: `  ${'C'.repeat(140)}` }, 'C'.repeat(100)],
].map(([label, meta, profileName, update, expected]) => ({ id: uuid('c'), label, meta, profileName, update, expected }))

const fingerprint = (db) =>
    json(db, `SELECT json_build_object(
  'functions', (SELECT json_agg(json_build_object('f', p.oid::regprocedure::text, 'src', md5(p.prosrc), 'cfg', p.proconfig,
      'definer', p.prosecdef, 'owner', pg_get_userbyid(p.proowner), 'acl', p.proacl::text[]) ORDER BY p.oid::regprocedure::text)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'auth') AND p.proname NOT IN ('handle_new_user', 'fill_profile_name_from_auth')),
  'policies', (SELECT json_agg(json_build_object('t', polrelid::regclass::text, 'name', polname, 'cmd', polcmd,
      'roles', polroles::regrole[]::text[], 'qual', pg_get_expr(polqual, polrelid), 'check', pg_get_expr(polwithcheck, polrelid))
      ORDER BY polrelid::regclass::text, polname) FROM pg_policy),
  'triggers', (SELECT json_agg(json_build_object('def', pg_get_triggerdef(t.oid), 'enabled', t.tgenabled) ORDER BY t.tgrelid::regclass::text, t.tgname)
    FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgname <> 'on_auth_user_name_updated'),
  'columns', (SELECT json_agg(json_build_object('c', table_schema || '.' || table_name || '.' || column_name, 'type', data_type,
      'default', column_default, 'null', is_nullable) ORDER BY table_schema, table_name, ordinal_position)
    FROM information_schema.columns WHERE table_schema IN ('public', 'auth')),
  'tables', (SELECT json_agg(json_build_object('t', c.oid::regclass::text, 'acl', c.relacl::text[], 'rls', c.relrowsecurity,
      'owner', pg_get_userbyid(c.relowner)) ORDER BY c.oid::regclass::text)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'auth') AND c.relkind IN ('r', 'v', 'p'))
);`)

const functionFacts = (db, name) =>
    json(db, `SELECT coalesce((SELECT json_build_object('owner', pg_get_userbyid(p.proowner), 'definer', p.prosecdef, 'config', p.proconfig,
    'acl', p.proacl::text[], 'returns', p.prorettype::regtype::text, 'lang', l.lanname, 'volatile', p.provolatile,
    'anon', has_function_privilege('anon', p.oid, 'EXECUTE'), 'authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
    'service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'))
  FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.${name}()')), 'null'::json);`)

const triggerFacts = (db, name) =>
    json(db, `SELECT coalesce((SELECT json_build_object('table', t.tgrelid::regclass::text, 'function', t.tgfoid::regproc::text,
    'enabled', t.tgenabled, 'def', pg_get_triggerdef(t.oid)) FROM pg_trigger t WHERE t.tgname = ${lit(name)}), 'null'::json);`)

const serverEnv = { PATH: process.env.PATH ?? '/usr/bin', TMPDIR: work, LANG: 'C.UTF-8' }
let started = false
try {
    const migrations = readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort()
    const hasNew = migrations.includes(NEW_FILE)
    console.log(`migrations: ${migrations.length} in ${migrationsDir}; ${NEW_FILE} ${hasNew ? 'present' : 'absent'}`)
    if (hasNew && migrations.at(-1) !== NEW_FILE) throw new Error(`${NEW_FILE} must sort last`)

    const init = run(join(pgBin, 'initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C', '--no-sync'], { env: serverEnv })
    if (init.status !== 0) throw new Error(`initdb failed: ${init.stderr}`)
    const start = run(join(pgBin, 'pg_ctl'), ['-D', data, '-l', join(work, 'postgres.log'), '-w', '-o',
        `-p ${port} -h 127.0.0.1 -k ${data} -c fsync=off`, 'start'], { env: serverEnv })
    if (start.status !== 0) throw new Error(`pg_ctl start failed: ${start.stderr}`)
    started = true
    console.log(`postgres ${mustSql('postgres', 'SHOW server_version;', 'version').out} on 127.0.0.1:${port}, data ${data}`)

    mustSql('postgres', CLUSTER_ROLES, 'roles')
    for (const db of ['base', 'head']) {
        const created = run(psqlPath, ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres', '-c', `CREATE DATABASE ${db}`], { env: psqlEnv })
        if (created.status !== 0) throw new Error(`create ${db}: ${created.stderr}`)
        mustSql(db, BOOTSTRAP, 'bootstrap')
        for (const file of migrations.filter((name) => name !== NEW_FILE)) mustSql(db, migrationText(file), basename(file))
        // Accounts made before the migration, by the function as it was.
        for (const c of [...BACKFILL]) {
            const made = authInsert(db, c.id, c.meta)
            if (!made.ok) throw new Error(`backfill fixture: ${made.err}`)
            if (c.profileName !== null) mustSql(db, `UPDATE public.profiles SET full_name = ${lit(c.profileName)} WHERE id = ${lit(c.id)};`, 'fixture name')
        }
    }
    console.log(`loaded ${migrations.filter((name) => name !== NEW_FILE).length} migrations into base and head`)

    const before = profiles('head')
    if (hasNew) {
        const applied = sql('head', migrationText(NEW_FILE))
        check(`${NEW_FILE} applies in one transaction`, applied.ok, applied.err.split('\n')[0])
    } else {
        check(`${NEW_FILE} applies in one transaction`, false, 'not in this tree')
    }
    const after = profiles('head')
    const stamps = timestampColumns('head')

    console.log('\n# The backfill')
    for (const c of BACKFILL) {
        const row = after[c.id]
        const filled = c.expected !== c.profileName
        const othersSame = filled
            ? same(without(row, ['full_name', 'updated_at']), without(before[c.id], ['full_name', 'updated_at']))
            : same(row, before[c.id])
        check(`backfill: ${c.label}`, row?.full_name === c.expected && othersSame,
            `got ${show(row?.full_name)}, want ${show(c.expected)}${othersSame ? '' : '; other columns changed'}`)
    }

    console.log('\n# New accounts')
    for (const c of NEW_ACCOUNTS) {
        const made = { base: authInsert('base', c.id, c.meta), head: authInsert('head', c.id, c.meta) }
        const base = profiles('base')[c.id]
        const head = profiles('head')[c.id]
        const warned = /Failed to/.test(made.head.err)
        const restSame = same(without(head, ['full_name', ...stamps]), without(base, ['full_name', ...stamps]))
            && stamps.every((key) => (head?.[key] === null) === (base?.[key] === null))
        check(`new account: ${c.label}`, made.head.ok && !warned && head?.full_name === c.expected && restSame,
            `got ${show(head?.full_name)}, want ${show(c.expected)}, base ${show(base?.full_name)}${restSame ? '' : '; other columns differ from base'}${warned ? '; profile warning' : ''}`)
    }

    console.log('\n# A name after the account exists')
    for (const c of LATE) {
        const made = authInsert('head', c.id, c.meta)
        if (!made.ok) throw new Error(`late fixture: ${made.err}`)
        if (c.profileName !== undefined) memberSetsName('head', c.id, c.profileName)
        const pre = profiles('head')[c.id]
        const updated = authUpdateMeta('head', c.id, c.update)
        const post = profiles('head')[c.id]
        const changed = post?.full_name !== pre?.full_name
        const othersSame = same(without(post, ['full_name', 'updated_at']), without(pre, ['full_name', 'updated_at']))
            && (changed || same(post, pre))
        check(`late name: ${c.label}`, updated.ok && !/Failed to/.test(updated.err) && post?.full_name === c.expected && othersSame,
            `got ${show(post?.full_name)}, want ${show(c.expected)}${othersSame ? '' : '; other columns changed'}`)
    }
    const otherUpdate = uuid('d')
    authInsert('head', otherUpdate, { full_name: 'Stays Put' })
    const preOther = profiles('head')[otherUpdate]
    const emailChange = sql('head', `SET ROLE supabase_auth_admin; UPDATE auth.users SET email = 'moved@example.invalid', last_sign_in_at = now() WHERE id = ${lit(otherUpdate)};`)
    check('late name: an auth update that leaves the name alone changes no profile', emailChange.ok && same(profiles('head')[otherUpdate], preOther))

    console.log('\n# Run the migration again')
    if (hasNew) {
        const first = profiles('head')
        const again = sql('head', migrationText(NEW_FILE))
        check('second run applies and changes no profile', again.ok && same(first, profiles('head')), again.err.split('\n')[0])
    } else {
        check('second run applies and changes no profile', false, 'not in this tree')
    }

    console.log('\n# Profile errors')
    // A profile error is logged, never raised: the auth write still lands. A constraint added and dropped in the
    // same transaction makes the profile write fail.
    const refuse = `ALTER TABLE public.profiles ADD CONSTRAINT check_signup_name_refuses CHECK (full_name IS DISTINCT FROM 'Refused Name') NOT VALID;`
    const unrefuse = `ALTER TABLE public.profiles DROP CONSTRAINT check_signup_name_refuses;`
    const blocked = uuid('e')
    authInsert('head', blocked, {})
    const updateRefused = sql('head', `${refuse}
SET ROLE supabase_auth_admin;
UPDATE auth.users SET raw_user_meta_data = raw_user_meta_data || '{"full_name":"Refused Name"}'::jsonb WHERE id = ${lit(blocked)};
RESET ROLE;
${unrefuse}
SELECT json_build_object('auth', (SELECT raw_user_meta_data ->> 'full_name' FROM auth.users WHERE id = ${lit(blocked)}),
  'profile', (SELECT full_name FROM public.profiles WHERE id = ${lit(blocked)}));`)
    const updateFacts = updateRefused.ok ? JSON.parse(updateRefused.out.split('\n').filter(Boolean).at(-1)) : {}
    check('profile error: a failing profile write never blocks the auth update',
        updateRefused.ok && updateFacts.auth === 'Refused Name' && updateFacts.profile === null && /Failed to fill profile name/.test(updateRefused.err),
        updateRefused.ok ? `auth ${show(updateFacts.auth)}, profile ${show(updateFacts.profile)}, warning ${/Failed to fill profile name/.test(updateRefused.err)}` : updateRefused.err.split('\n')[0])
    const blockedNew = uuid('e')
    const insertRefused = sql('head', `${refuse}
SET ROLE supabase_auth_admin;
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES (${lit(blockedNew)}, ${lit(`${blockedNew}@example.invalid`)}, '{"full_name":"Refused Name"}'::jsonb);
RESET ROLE;
${unrefuse}
SELECT json_build_object('auth', (SELECT count(*) FROM auth.users WHERE id = ${lit(blockedNew)}),
  'profile', (SELECT count(*) FROM public.profiles WHERE id = ${lit(blockedNew)}));`)
    const insertFacts = insertRefused.ok ? JSON.parse(insertRefused.out.split('\n').filter(Boolean).at(-1)) : {}
    check('profile error: a failing profile write never blocks the sign-up',
        insertRefused.ok && insertFacts.auth === 1 && insertFacts.profile === 0 && /Failed to create profile/.test(insertRefused.err),
        insertRefused.ok ? `auth rows ${insertFacts.auth}, profile rows ${insertFacts.profile}` : insertRefused.err.split('\n')[0])

    console.log('\n# Catalog')
    const baseFn = functionFacts('base', 'handle_new_user')
    const headFn = functionFacts('head', 'handle_new_user')
    check('handle_new_user: owner, SECURITY DEFINER, grants, language and return type as before',
        same(without(headFn, ['config']), without(baseFn, ['config'])) && headFn.definer === true,
        `owner ${headFn.owner}, definer ${headFn.definer}, anon ${headFn.anon}, authenticated ${headFn.authenticated}, service_role ${headFn.service_role}`)
    check('handle_new_user: search_path is empty', same(headFn.config, ['search_path=""']), `config ${JSON.stringify(headFn.config)}`)
    const fill = functionFacts('head', 'fill_profile_name_from_auth')
    check('fill_profile_name_from_auth: SECURITY DEFINER, owner postgres, empty search_path',
        fill !== null && fill.definer === true && fill.owner === 'postgres' && same(fill.config, ['search_path=""']),
        fill ? `owner ${fill.owner}, definer ${fill.definer}, config ${JSON.stringify(fill.config)}` : 'missing')
    check('fill_profile_name_from_auth: anon and authenticated cannot execute it',
        fill !== null && fill.anon === false && fill.authenticated === false, fill ? `anon ${fill.anon}, authenticated ${fill.authenticated}` : 'missing')
    const created = triggerFacts('head', 'on_auth_user_created')
    check('on_auth_user_created unchanged', same(created, triggerFacts('base', 'on_auth_user_created')) && created?.enabled === 'O', created?.def ?? 'missing')
    const late = triggerFacts('head', 'on_auth_user_name_updated')
    check('on_auth_user_name_updated: AFTER UPDATE row trigger on auth.users',
        late !== null && late.table === 'auth.users' && late.enabled === 'O' && /AFTER UPDATE ON auth\.users FOR EACH ROW/.test(late.def), late?.def ?? 'missing')
    const baseFp = fingerprint('base')
    const headFp = fingerprint('head')
    for (const part of Object.keys(baseFp)) {
        check(`nothing else changed: ${part}`, same(baseFp[part], headFp[part]), `${baseFp[part]?.length ?? 0} items`)
    }
} finally {
    if (started) {
        const stop = run(join(pgBin, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], { env: serverEnv })
        console.log(stop.status === 0 ? '\npostgres stopped' : `\npg_ctl stop failed: ${stop.stderr}`)
    }
    if (existsSync(join(data, 'postmaster.pid'))) {
        console.log(`postgres may still run; data kept at ${data}`)
    } else {
        rmSync(work, { recursive: true, force: true })
    }
}

console.log(failures.length ? `\n${failures.length} FAILED` : '\nall passed')
process.exit(failures.length ? 1 : 0)
