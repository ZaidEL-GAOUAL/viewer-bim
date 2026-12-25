// Créer un compte et son entreprise : ce que partagent l'inscription, la première installation, l'invitation et la validation.

import { COMPANY_TYPES, isCompanyTypeId, STARTER_PROFILES, type CompanyTypeId } from '../../src/platform/modules.ts';
import { actAs, type Db } from './db.ts';
import { given, oneOf, text, type Body } from './validate.ts';

export interface Account { id: string; email: string; passwordHash: string | null; confirmed: boolean; suspended: boolean; wanted: Wanted }
/** Ce qui a été demandé à l'inscription, gardé avec le compte jusqu'à ce qu'il soit confirmé. */
export interface Wanted { displayName?: string; companyName?: string; companyType?: CompanyTypeId }

export const findAccount = (db: Db, email: string): Promise<Account | undefined> => db.first<Account>(
  `select id, email, encrypted_password as "passwordHash", email_confirmed_at is not null as confirmed, suspended_at is not null as suspended, coalesce(raw_user_meta_data -> 'wanted', '{}') as wanted
   from auth.users where email = $1`, [email]);

/**
 * Le compte, pas encore ouvert. Un déclencheur crée son profil et son espace personnel. `passwordHash` : null tant que personne n'a prouvé
 * que l'adresse est la sienne. Un mot de passe choisi avant serait celui du premier venu.
 */
export async function createAccount(db: Db, email: string, passwordHash: string | null, wanted: Wanted): Promise<string> {
  const row = await db.first<{ id: string }>(
    `insert into auth.users (email, encrypted_password, raw_user_meta_data) values ($1, $2, $3) returning id`,
    [email, passwordHash, JSON.stringify({ display_name: wanted.displayName ?? '', wanted })]);
  return row!.id;
}

/**
 * Ouvre un compte dont l'adresse vient d'être prouvée (lien reçu, invitation) ou garantie (administrateur du serveur) : mot de passe et
 * nom de cette demande-ci, puis l'entreprise demandée. Les autres liens de confirmation du compte ne valent plus. Sans mot de passe, un
 * lien pour le choisir doit suivre.
 */
export async function openAccount(db: Db, userId: string, passwordHash: string | null, wanted: Wanted): Promise<void> {
  await db.run(
    `update auth.users set email_confirmed_at = now(), encrypted_password = $2, raw_user_meta_data = jsonb_build_object('display_name', $3::text) where id = $1`,
    [userId, passwordHash, wanted.displayName ?? '']);
  await db.run('update public.profiles set display_name = $2 where id = $1', [userId, wanted.displayName ?? '']);
  await db.run(`delete from auth.tokens where user_id = $1`, [userId]);
  if (wanted.companyName) {
    await actAs(db, userId);
    await createCompany(db, wanted.companyName, wanted.companyType ?? 'autre');
  }
}

/** L'entreprise de la personne au nom de qui se fait la transaction ; son type règle les modules de départ. Elle a aussi des profils tout prêts. */
export async function createCompany(db: Db, name: string, type: CompanyTypeId): Promise<string> {
  const id = globalThis.crypto.randomUUID();
  const off: readonly string[] = COMPANY_TYPES.find((item) => item.id === type)?.off ?? [];
  await db.run(`insert into public.organisations (id, name, type, modules_off) values ($1, $2, $3, $4)`, [id, name, type, off]);
  await db.run(
    `insert into public.company_profiles (organisation_id, name, shown, available)
     select $1, r.name, r.shown, r.available from jsonb_to_recordset($2::jsonb) as r (name text, shown text[], available text[])`, [id, JSON.stringify(STARTER_PROFILES)]);
  return id;
}

export const displayName = (body: Body): string => text(body, 'displayName', 'Nom', 120);
export const companyType = (body: Body, name: string): CompanyTypeId => oneOf(body, name, 'Type d’entreprise', isCompanyTypeId);

export function wantedOf(body: Body): Wanted {
  const wanted: Wanted = { displayName: displayName(body) };
  if (given(body, 'companyName') && body.companyName !== null && body.companyName !== '') {
    wanted.companyName = text(body, 'companyName', 'Nom de l’entreprise', 200);
    wanted.companyType = given(body, 'companyType') && body.companyType !== null ? companyType(body, 'companyType') : 'autre';
  }
  return wanted;
}
