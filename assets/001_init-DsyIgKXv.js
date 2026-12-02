var e=`-- =============================================================================
-- Tribu : schéma initial (version 3)
--
-- À coller dans l'éditeur SQL de Supabase (SQL Editor > New query > Run), une
-- seule fois, sur un projet neuf. L'appli Tribu fournit ce script avec le code
-- d'initialisation déjà renseigné : ne pas utiliser ce fichier tel quel.
--
-- Référence : docs/architecture.md (sections 6 et 7).
-- Une base installée avec la version 1 passe en version 2 par 002_series_decoupage.sql, puis en
-- version 3 par 003_mensuel_repetable.sql ; une base en version 2 passe directement par 003.
-- Le résultat est le même que ce script (les fonctions touchées sont identiques).
-- Principes :
--   * une base peut contenir plusieurs tribus étanches ;
--   * on voit un enfant si l'on appartient à sa tribu ET si l'on a un droit sur lui ;
--   * aucun accès pour un visiteur non connecté (rôle anon) ;
--   * les écritures sensibles passent par des fonctions (RPC) qui vérifient tout ;
--   * les fonctions d'aide vivent dans le schéma « prive », non exposé par l'API.
-- =============================================================================

begin;

do $$
begin
  if '__CODE_HACHE__' !~ '^[0-9a-f]{64}$' then
    raise exception 'Script incomplet : utilisez le script généré par l''appli Tribu (code d''initialisation manquant).';
  end if;
end
$$;

create extension if not exists btree_gist with schema extensions;

create schema prive;
revoke all on schema prive from public;
grant usage on schema prive to authenticated;

-- -----------------------------------------------------------------------------
-- Tables
-- -----------------------------------------------------------------------------

create table public.personne (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users (id) on delete set null,
  nom text not null check (char_length(nom) between 1 and 80),
  avatar jsonb not null default '{}'::jsonb,
  couleur text check (couleur ~ '^#[0-9a-fA-F]{6}$'),
  a_un_compte boolean generated always as (user_id is not null) stored,
  cree_le timestamptz not null default now()
);
comment on table public.personne is
  'Un adulte du cercle. Existe une seule fois par base, même s''il appartient à plusieurs tribus. user_id vide tant qu''aucun compte n''est lié.';

create table public.installation (
  id boolean primary key default true check (id),
  version_schema integer not null,
  code_hache bytea not null,
  installateur_id uuid references public.personne (id),
  initialisee_le timestamptz
);
comment on table public.installation is
  'Une seule ligne. L''installateur est la personne qui a créé la base ; lui seul crée des tribus.';

create table public.tribu (
  id uuid primary key default gen_random_uuid(),
  nom text not null check (char_length(nom) between 1 and 80),
  couleur text check (couleur ~ '^#[0-9a-fA-F]{6}$'),
  embleme text check (char_length(embleme) <= 16),
  archivee_le timestamptz,
  cree_le timestamptz not null default now()
);

create table public.appartenance (
  tribu_id uuid not null references public.tribu (id),
  personne_id uuid not null references public.personne (id),
  lien text check (char_length(lien) <= 80),
  est_admin boolean not null default false,
  retiree_le timestamptz,
  cree_le timestamptz not null default now(),
  primary key (tribu_id, personne_id)
);
create index appartenance_personne on public.appartenance (personne_id);

create table public.enfant (
  id uuid primary key default gen_random_uuid(),
  tribu_id uuid not null references public.tribu (id),
  prenom text not null check (char_length(prenom) between 1 and 80),
  couleur text check (couleur ~ '^#[0-9a-fA-F]{6}$'),
  avatar jsonb not null default '{}'::jsonb,
  archive_le timestamptz,
  cree_le timestamptz not null default now(),
  unique (tribu_id, id)
);

create table public.droit (
  tribu_id uuid not null,
  enfant_id uuid not null,
  personne_id uuid not null,
  role text not null check (role in ('responsable', 'accompagnant')),
  retire_le timestamptz,
  modifie_le timestamptz not null default now(),
  primary key (enfant_id, personne_id),
  foreign key (tribu_id, enfant_id) references public.enfant (tribu_id, id),
  foreign key (tribu_id, personne_id)
    references public.appartenance (tribu_id, personne_id) on delete restrict
);
create index droit_personne on public.droit (personne_id);

create table public.foyer (
  id uuid primary key default gen_random_uuid(),
  tribu_id uuid not null references public.tribu (id),
  nom text not null check (char_length(nom) between 1 and 80),
  couleur text check (couleur ~ '^#[0-9a-fA-F]{6}$'),
  createur_id uuid not null references public.personne (id),
  cree_le timestamptz not null default now(),
  unique (tribu_id, id)
);

create table public.foyer_enfant (
  tribu_id uuid not null,
  foyer_id uuid not null,
  enfant_id uuid not null,
  retire_le timestamptz,
  primary key (foyer_id, enfant_id),
  unique (tribu_id, enfant_id, foyer_id),
  foreign key (tribu_id, foyer_id) references public.foyer (tribu_id, id),
  foreign key (tribu_id, enfant_id) references public.enfant (tribu_id, id)
);

create table public.serie (
  id uuid primary key default gen_random_uuid(),
  tribu_id uuid not null,
  enfant_id uuid not null,
  nature text not null check (nature in ('garde', 'activite')),
  intervalle_semaines smallint not null check (intervalle_semaines in (1, 2)),
  jours smallint[] not null
    check (cardinality(jours) between 1 and 7 and jours <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  debut_le date not null,
  fin_le date not null,
  modele jsonb not null default '{}'::jsonb,
  cree_par uuid references public.personne (id),
  cree_le timestamptz not null default now(),
  modifie_le timestamptz not null default now(),
  frequence text not null default 'semaine',
  rang_mois smallint,
  check (fin_le >= debut_le),
  constraint serie_duree_max check (fin_le <= (debut_le + interval '1 year')::date),
  constraint serie_frequence_valeurs check (frequence in ('semaine', 'mois')),
  constraint serie_semaine_sans_rang check (frequence <> 'semaine' or rang_mois is null),
  constraint serie_mois_regle check (
    frequence <> 'mois'
    or (rang_mois is not null and rang_mois in (1, 2, 3, 4, -1)
        and cardinality(jours) = 1 and intervalle_semaines = 1)),
  unique (tribu_id, enfant_id, id),
  foreign key (tribu_id, enfant_id) references public.enfant (tribu_id, id)
);

create table public.garde (
  id uuid primary key default gen_random_uuid(),
  tribu_id uuid not null,
  enfant_id uuid not null,
  foyer_id uuid not null,
  debut timestamptz not null,
  fin timestamptz not null,
  serie_id uuid,
  cree_par uuid references public.personne (id),
  cree_le timestamptz not null default now(),
  modifie_le timestamptz not null default now(),
  check (fin > debut),
  unique (tribu_id, enfant_id, id),
  foreign key (tribu_id, enfant_id, foyer_id)
    references public.foyer_enfant (tribu_id, enfant_id, foyer_id),
  foreign key (tribu_id, enfant_id, serie_id)
    references public.serie (tribu_id, enfant_id, id) on delete set null (serie_id),
  constraint garde_sans_chevauchement
    exclude using gist (enfant_id with =, tstzrange(debut, fin, '[)') with &&)
);
create index garde_enfant_debut on public.garde (enfant_id, debut);

create table public.activite (
  id uuid primary key default gen_random_uuid(),
  tribu_id uuid not null,
  enfant_id uuid not null,
  nom text not null check (char_length(nom) between 1 and 80),
  icone text check (char_length(icone) <= 16),
  lieu text check (char_length(lieu) <= 120),
  debut timestamptz not null,
  fin timestamptz not null,
  emmene_id uuid references public.personne (id),
  recupere_id uuid references public.personne (id),
  serie_id uuid,
  cree_par uuid references public.personne (id),
  cree_le timestamptz not null default now(),
  modifie_le timestamptz not null default now(),
  check (fin > debut),
  unique (tribu_id, enfant_id, id),
  foreign key (tribu_id, enfant_id) references public.enfant (tribu_id, id),
  foreign key (tribu_id, enfant_id, serie_id)
    references public.serie (tribu_id, enfant_id, id) on delete set null (serie_id)
);
create index activite_enfant_debut on public.activite (enfant_id, debut);

create table public.commentaire (
  id uuid primary key default gen_random_uuid(),
  tribu_id uuid not null,
  enfant_id uuid not null,
  garde_id uuid,
  activite_id uuid,
  jour date,
  auteur_id uuid not null references public.personne (id),
  texte text not null check (char_length(texte) between 1 and 2000),
  cree_le timestamptz not null default now(),
  modifie_le timestamptz not null default now(),
  check (num_nonnulls(garde_id, activite_id, jour) = 1),
  foreign key (tribu_id, enfant_id) references public.enfant (tribu_id, id),
  foreign key (tribu_id, enfant_id, garde_id)
    references public.garde (tribu_id, enfant_id, id) on delete cascade,
  foreign key (tribu_id, enfant_id, activite_id)
    references public.activite (tribu_id, enfant_id, id) on delete cascade
);
create index commentaire_enfant on public.commentaire (enfant_id);

create table public.notification (
  id uuid primary key default gen_random_uuid(),
  destinataire_id uuid not null,
  tribu_id uuid not null,
  enfant_id uuid,
  type text not null,
  contenu jsonb not null default '{}'::jsonb,
  lu_le timestamptz,
  cree_le timestamptz not null default now(),
  foreign key (tribu_id, destinataire_id) references public.appartenance (tribu_id, personne_id),
  foreign key (tribu_id, enfant_id) references public.enfant (tribu_id, id)
);
create index notification_destinataire on public.notification (destinataire_id, cree_le desc);

create table public.invitation (
  id uuid primary key default gen_random_uuid(),
  jeton_hache bytea not null unique,
  tribu_id uuid not null,
  personne_id uuid not null,
  cree_par uuid not null references public.personne (id),
  cree_le timestamptz not null default now(),
  expire_le timestamptz not null,
  utilisee_le timestamptz,
  annulee_le timestamptz,
  foreign key (tribu_id, personne_id) references public.appartenance (tribu_id, personne_id)
);

create table public.tentative_invitation (
  id bigint generated always as identity primary key,
  user_id uuid,
  essai_le timestamptz not null default now()
);
create index tentative_invitation_essai on public.tentative_invitation (essai_le);

-- -----------------------------------------------------------------------------
-- Fonctions d'aide (schéma prive, SECURITY DEFINER : elles lisent sans RLS)
-- -----------------------------------------------------------------------------

create function prive.moi() returns uuid
language sql stable security definer set search_path = '' as $$
  select p.id from public.personne p where p.user_id = auth.uid()
$$;

create function prive.est_installateur() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.installation i
    join public.personne p on p.id = i.installateur_id
    where p.user_id = auth.uid()
  )
$$;

create function prive.membre_tribu(p_tribu uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.appartenance a
    join public.personne p on p.id = a.personne_id
    where a.tribu_id = p_tribu and p.user_id = auth.uid() and a.retiree_le is null
  )
$$;

create function prive.admin_tribu(p_tribu uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.appartenance a
    join public.personne p on p.id = a.personne_id
    where a.tribu_id = p_tribu and p.user_id = auth.uid()
      and a.retiree_le is null and a.est_admin
  )
$$;

-- Droit actif d'une personne donnée sur un enfant (appartenance active comprise).
create function prive.role_de(p_personne uuid, p_enfant uuid) returns text
language sql stable security definer set search_path = '' as $$
  select d.role from public.droit d
  join public.appartenance a on a.tribu_id = d.tribu_id and a.personne_id = d.personne_id
  where d.enfant_id = p_enfant and d.personne_id = p_personne
    and d.retire_le is null and a.retiree_le is null
$$;

create function prive.role_sur(p_enfant uuid) returns text
language sql stable security definer set search_path = '' as $$
  select prive.role_de(prive.moi(), p_enfant)
$$;

-- Un enfant archivé n'est plus visible que de ses responsables.
create function prive.peut_voir(p_enfant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case prive.role_sur(p_enfant)
    when 'responsable' then true
    when 'accompagnant' then exists (
      select 1 from public.enfant e where e.id = p_enfant and e.archive_le is null)
    else false
  end
$$;

create function prive.peut_modifier(p_enfant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(prive.role_sur(p_enfant) = 'responsable', false)
     and exists (select 1 from public.enfant e where e.id = p_enfant and e.archive_le is null)
$$;

create function prive.responsables(p_enfant uuid) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(d.personne_id), '{}'::uuid[])
  from public.droit d
  join public.appartenance a on a.tribu_id = d.tribu_id and a.personne_id = d.personne_id
  where d.enfant_id = p_enfant and d.role = 'responsable'
    and d.retire_le is null and a.retiree_le is null
$$;

-- Personnes visibles : soi, celles qui partagent un enfant visible, celles des
-- tribus dont on est admin, et les auteurs de commentaires visibles.
create function prive.personne_visible(p_personne uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_personne = prive.moi()
    or exists (
      select 1 from public.droit d
      join public.appartenance a on a.tribu_id = d.tribu_id and a.personne_id = d.personne_id
      where d.personne_id = p_personne and d.retire_le is null and a.retiree_le is null
        and prive.peut_voir(d.enfant_id))
    or exists (
      select 1 from public.appartenance a
      where a.personne_id = p_personne and a.retiree_le is null and prive.admin_tribu(a.tribu_id))
    or exists (
      select 1 from public.commentaire c
      where c.auteur_id = p_personne and prive.peut_voir(c.enfant_id))
$$;

-- Un admin ne modifie une personne sans compte que si toutes ses tribus sont les siennes.
create function prive.admin_de_personne_sans_compte(p_personne uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.personne p where p.id = p_personne and p.user_id is null)
     and exists (select 1 from public.appartenance a where a.personne_id = p_personne)
     and not exists (
       select 1 from public.appartenance a
       where a.personne_id = p_personne and not prive.admin_tribu(a.tribu_id))
$$;

create function prive.foyer_visible(p_foyer uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
      select 1 from public.foyer f
      where f.id = p_foyer and f.createur_id = prive.moi() and prive.membre_tribu(f.tribu_id))
    or exists (
      select 1 from public.foyer_enfant fe
      where fe.foyer_id = p_foyer and fe.retire_le is null and prive.peut_voir(fe.enfant_id))
$$;

-- Notifie les destinataires proposés qui ont un droit actif sur l'enfant, sauf l'auteur.
create function prive.notifier(
  p_tribu uuid, p_enfant uuid, p_type text, p_contenu jsonb, p_destinataires uuid[]
) returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.notification (destinataire_id, tribu_id, enfant_id, type, contenu)
  select distinct d.personne_id, p_tribu, p_enfant, p_type, p_contenu
  from public.droit d
  join public.appartenance a on a.tribu_id = d.tribu_id and a.personne_id = d.personne_id
  where d.enfant_id = p_enfant and d.retire_le is null and a.retiree_le is null
    and d.personne_id = any (p_destinataires)
    and d.personne_id is distinct from prive.moi()
$$;

-- Avis adressé à une personne qui n'a plus accès (retrait) : contenu réduit, sans enfant.
create function prive.aviser(p_tribu uuid, p_personne uuid, p_type text, p_contenu jsonb)
returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.notification (destinataire_id, tribu_id, enfant_id, type, contenu)
  values (p_personne, p_tribu, null, p_type, p_contenu)
$$;

-- Retire un droit, désaffecte les trajets à venir de la personne et prévient.
create function prive.retirer_droit(p_enfant uuid, p_personne uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_enfant public.enfant;
begin
  select * into v_enfant from public.enfant where id = p_enfant;
  update public.droit set retire_le = now(), modifie_le = now()
   where enfant_id = p_enfant and personne_id = p_personne and retire_le is null;
  if not found then
    return;
  end if;
  -- Une seule mise à jour par activité : si la personne emmène ET récupère, deux
  -- mises à jour successives laisseraient un trajet confié à quelqu'un sans droit,
  -- que le contrôle avant écriture refuse (recupere_sans_droit).
  update public.activite
     set emmene_id = case when emmene_id = p_personne then null else emmene_id end,
         recupere_id = case when recupere_id = p_personne then null else recupere_id end
   where enfant_id = p_enfant and debut > now()
     and (emmene_id = p_personne or recupere_id = p_personne);
  -- Le modèle d'une série d'activités garde « emmene_id » et « recupere_id » dans un JSON,
  -- hors de toute clé étrangère : on y remet à vide la personne qui perd son droit, pour que
  -- la série ne recrée pas de trajet à son nom. Toutes les séries d'activités de l'enfant
  -- sont concernées, sans condition de date : le modèle ne sert qu'à créer des occurrences.
  update public.serie
     set modele = modele
       || case when prive.uuid_ou_nul(modele ->> 'emmene_id') = p_personne
               then jsonb_build_object('emmene_id', null) else '{}'::jsonb end
       || case when prive.uuid_ou_nul(modele ->> 'recupere_id') = p_personne
               then jsonb_build_object('recupere_id', null) else '{}'::jsonb end
   where enfant_id = p_enfant and nature = 'activite'
     and (prive.uuid_ou_nul(modele ->> 'emmene_id') = p_personne
          or prive.uuid_ou_nul(modele ->> 'recupere_id') = p_personne);
  perform prive.aviser(v_enfant.tribu_id, p_personne, 'retrait_droit',
    jsonb_build_object('prenom', v_enfant.prenom));
  perform prive.notifier(v_enfant.tribu_id, p_enfant, 'droit_retire',
    jsonb_build_object('personne_id', p_personne), prive.responsables(p_enfant));
end
$$;

-- -----------------------------------------------------------------------------
-- Déclencheurs
-- -----------------------------------------------------------------------------

-- Vrai pendant la fusion de deux personnes (accepter_invitation) : les contrôles et
-- notifications des déclencheurs sont alors suspendus. Réglage local à la transaction,
-- posé uniquement par cette fonction ; l'API n'expose pas set_config.
create function prive.fusion_en_cours() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(current_setting('tribu.fusion_en_cours', true), '') = 'oui'
$$;

-- Vrai pendant une écriture groupée (série, découpage d'une garde) : seule la notification
-- par ligne de prive.apres_ecriture est suspendue ; la fonction qui pose ce réglage émet à
-- la place UNE notification pour l'opération. Les contrôles de prive.avant_ecriture_planning
-- restent actifs. Réglage local à la transaction, posé puis retiré uniquement par ces
-- fonctions ; l'API n'expose pas set_config.
create function prive.ecriture_groupee() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(current_setting('tribu.ecriture_groupee', true), '') = 'oui'
$$;

create function prive.avant_ecriture_planning() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if prive.fusion_en_cours() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    -- Les droits d'abord : ce déclencheur passe AVANT la règle RLS (WITH CHECK). Sans ce
    -- contrôle, un compte sans droit apprendrait, par les erreurs ci-dessous, si un foyer
    -- est lié à un enfant ou si une personne a un droit sur lui. Pas à la modification :
    -- la règle USING filtre déjà les lignes, et retirer_droit met à jour activite et serie
    -- pour un admin qui n'est pas forcément responsable de l'enfant.
    -- Conséquence : une insertion directe dans serie, garde ou activite hors session de
    -- l'appli (éditeur SQL de Supabase, rôle service_role) n'a pas de personne courante
    -- (prive.moi() est nul) et est refusée par droit_insuffisant. Les modifications et
    -- suppressions ne sont pas concernées. Les écritures du planning passent par l'appli.
    -- Reprise de données (réservée au propriétaire de la base) : désactiver le déclencheur
    -- le temps de l'import, puis le réactiver aussitôt :
    --   alter table public.garde disable trigger avant_ecriture;   (idem serie, activite)
    --   alter table public.garde enable trigger avant_ecriture;
    -- Désactivé, il ne contrôle plus rien (droits, foyer lié, trajets confiés, auteur, date
    -- de modification) : c'est à celui qui importe de fournir des lignes cohérentes. Les
    -- notifications (déclencheur apres_ecriture) restent actives. Procédure vérifiée
    -- seulement sur PGlite (supabase/tests/declencheur.test.ts), pas sur une base Supabase.
    if not prive.peut_modifier(new.enfant_id) then
      raise exception 'droit_insuffisant' using errcode = '42501';
    end if;
    new.cree_par := prive.moi();
  end if;
  new.modifie_le := now();

  if tg_table_name = 'garde' then
    if not exists (
      select 1 from public.foyer_enfant fe
      where fe.foyer_id = new.foyer_id and fe.enfant_id = new.enfant_id and fe.retire_le is null
    ) then
      raise exception 'foyer_non_lie' using errcode = '23514',
        detail = 'Ce foyer n''est pas lié à cet enfant.';
    end if;
  elsif tg_table_name = 'activite' then
    if new.emmene_id is not null and prive.role_de(new.emmene_id, new.enfant_id) is null then
      raise exception 'emmene_sans_droit' using errcode = '23514',
        detail = 'La personne qui emmène doit avoir un droit sur l''enfant.';
    end if;
    if new.recupere_id is not null and prive.role_de(new.recupere_id, new.enfant_id) is null then
      raise exception 'recupere_sans_droit' using errcode = '23514',
        detail = 'La personne qui récupère doit avoir un droit sur l''enfant.';
    end if;
  end if;
  return new;
end
$$;

create function prive.avant_ecriture_commentaire() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if prive.fusion_en_cours() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.auteur_id := prive.moi();
    if new.auteur_id is null then
      raise exception 'non_inscrit' using errcode = '42501';
    end if;
  end if;
  new.modifie_le := now();
  return new;
end
$$;

create function prive.apres_ecriture() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_tribu uuid;
  v_enfant uuid;
  v_id uuid;
  v_dest uuid[];
begin
  if prive.fusion_en_cours() then
    return null;
  end if;
  -- Écriture groupée : la fonction appelante notifie une seule fois pour toute l'opération.
  if prive.ecriture_groupee() then
    return null;
  end if;
  if tg_op = 'DELETE' then
    v_tribu := old.tribu_id; v_enfant := old.enfant_id; v_id := old.id;
  else
    v_tribu := new.tribu_id; v_enfant := new.enfant_id; v_id := new.id;
  end if;

  v_dest := prive.responsables(v_enfant);
  if tg_table_name = 'activite' then
    if tg_op <> 'DELETE' then
      v_dest := v_dest || array[new.emmene_id, new.recupere_id];
    end if;
    if tg_op <> 'INSERT' then
      v_dest := v_dest || array[old.emmene_id, old.recupere_id];
    end if;
  end if;

  perform prive.notifier(v_tribu, v_enfant, tg_table_name || '_' || lower(tg_op),
    jsonb_build_object('id', v_id, 'auteur_id', prive.moi()), v_dest);
  return null;
end
$$;

create trigger avant_ecriture before insert or update on public.serie
  for each row execute function prive.avant_ecriture_planning();
create trigger avant_ecriture before insert or update on public.garde
  for each row execute function prive.avant_ecriture_planning();
create trigger avant_ecriture before insert or update on public.activite
  for each row execute function prive.avant_ecriture_planning();
create trigger avant_ecriture before insert or update on public.commentaire
  for each row execute function prive.avant_ecriture_commentaire();

create trigger apres_ecriture after insert or update or delete on public.garde
  for each row execute function prive.apres_ecriture();
create trigger apres_ecriture after insert or update or delete on public.activite
  for each row execute function prive.apres_ecriture();
create trigger apres_ecriture after insert on public.commentaire
  for each row execute function prive.apres_ecriture();

-- -----------------------------------------------------------------------------
-- Fonctions appelées par l'appli (RPC)
-- Erreurs : message = code stable (en minuscules), à traduire dans l'appli.
-- -----------------------------------------------------------------------------

create function public.version_schema() returns integer
language sql stable security definer set search_path = '' as $$
  select version_schema from public.installation
$$;

-- Personne liée au compte connecté (personne.user_id n'est pas lisible directement).
create function public.moi() returns uuid
language sql stable security definer set search_path = '' as $$
  select prive.moi()
$$;

create function public.initialiser_installation(p_code text, p_nom text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_installation public.installation;
  v_moi uuid;
begin
  if auth.uid() is null then
    raise exception 'non_connecte' using errcode = '42501';
  end if;
  select * into v_installation from public.installation for update;
  if v_installation.initialisee_le is not null then
    raise exception 'deja_initialisee' using errcode = '42501';
  end if;
  if v_installation.code_hache is distinct from sha256(convert_to(p_code, 'UTF8')) then
    raise exception 'code_invalide' using errcode = '42501';
  end if;
  v_moi := prive.moi();
  if v_moi is null then
    insert into public.personne (user_id, nom) values (auth.uid(), p_nom) returning id into v_moi;
  end if;
  -- « where id » (toujours vrai, ligne unique) : Supabase refuse tout UPDATE sans
  -- WHERE (extension safeupdate), même dans une fonction.
  update public.installation set installateur_id = v_moi, initialisee_le = now() where id;
  return v_moi;
end
$$;

create function public.creer_tribu(p_nom text, p_couleur text default null, p_embleme text default null)
returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_tribu uuid;
begin
  if not prive.est_installateur() then
    raise exception 'reserve_installateur' using errcode = '42501';
  end if;
  insert into public.tribu (nom, couleur, embleme) values (p_nom, p_couleur, p_embleme)
  returning id into v_tribu;
  insert into public.appartenance (tribu_id, personne_id, est_admin)
  values (v_tribu, prive.moi(), true);
  return v_tribu;
end
$$;

-- Crée une personne sans compte dans une tribu (admin, ou responsable d'un enfant de la tribu).
create function public.creer_personne(
  p_tribu uuid, p_nom text, p_lien text default null, p_couleur text default null
) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_personne uuid;
begin
  if not prive.admin_tribu(p_tribu) and not exists (
    select 1 from public.droit d
    where d.tribu_id = p_tribu and d.personne_id = prive.moi()
      and d.role = 'responsable' and d.retire_le is null
  ) or not prive.membre_tribu(p_tribu) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  insert into public.personne (nom, couleur) values (p_nom, p_couleur) returning id into v_personne;
  insert into public.appartenance (tribu_id, personne_id, lien) values (p_tribu, v_personne, p_lien);
  return v_personne;
end
$$;

create function public.modifier_appartenance(
  p_tribu uuid, p_personne uuid, p_lien text, p_est_admin boolean
) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_app public.appartenance;
begin
  if not prive.admin_tribu(p_tribu) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  -- Verrou sur la tribu : deux admins ne se rétrogradent pas en même temps.
  perform 1 from public.tribu where id = p_tribu for update;
  select * into v_app from public.appartenance
   where tribu_id = p_tribu and personne_id = p_personne and retiree_le is null for update;
  if not found then
    raise exception 'hors_tribu' using errcode = '42501';
  end if;
  if v_app.est_admin and not p_est_admin and not exists (
    select 1 from public.appartenance a
    where a.tribu_id = p_tribu and a.personne_id <> p_personne
      and a.est_admin and a.retiree_le is null
  ) then
    raise exception 'dernier_admin' using errcode = '23514';
  end if;
  update public.appartenance set lien = p_lien, est_admin = p_est_admin
   where tribu_id = p_tribu and personne_id = p_personne;
end
$$;

-- Donne, change ou retire (p_role null) le droit d'une personne sur un enfant.
create function public.definir_droit(p_enfant uuid, p_personne uuid, p_role text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_tribu uuid;
  v_actuel text;
begin
  -- Verrou sur l'enfant : deux retraits simultanés ne laissent pas l'enfant sans responsable.
  select tribu_id into v_tribu from public.enfant where id = p_enfant for update;
  if v_tribu is null or not prive.peut_modifier(p_enfant) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  if p_role is not null and p_role not in ('responsable', 'accompagnant') then
    raise exception 'role_inconnu' using errcode = '22023';
  end if;

  v_actuel := prive.role_de(p_personne, p_enfant);
  if v_actuel = 'responsable' and p_role is distinct from 'responsable'
     and cardinality(prive.responsables(p_enfant)) <= 1 then
    raise exception 'dernier_responsable' using errcode = '23514';
  end if;

  if p_role is null then
    perform prive.retirer_droit(p_enfant, p_personne);
    return;
  end if;

  if not exists (
    select 1 from public.appartenance a
    where a.tribu_id = v_tribu and a.personne_id = p_personne and a.retiree_le is null
  ) then
    raise exception 'hors_tribu' using errcode = '42501';
  end if;

  insert into public.droit (tribu_id, enfant_id, personne_id, role)
  values (v_tribu, p_enfant, p_personne, p_role)
  on conflict (enfant_id, personne_id)
  do update set role = excluded.role, retire_le = null, modifie_le = now();

  perform prive.notifier(v_tribu, p_enfant, 'droit_attribue',
    jsonb_build_object('personne_id', p_personne, 'role', p_role),
    prive.responsables(p_enfant) || p_personne);
end
$$;

-- Retire une personne d'une tribu (admin, ou la personne elle-même).
create function public.retirer_membre(p_tribu uuid, p_personne uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_app public.appartenance;
  v_droit record;
begin
  if not prive.admin_tribu(p_tribu) and p_personne is distinct from prive.moi() then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  -- Verrous : la tribu (dernier admin) puis les enfants suivis (dernier responsable).
  perform 1 from public.tribu where id = p_tribu for update;
  perform 1 from public.enfant e
   where e.id in (select d.enfant_id from public.droit d
                  where d.tribu_id = p_tribu and d.personne_id = p_personne)
   order by e.id for update;
  select * into v_app from public.appartenance
   where tribu_id = p_tribu and personne_id = p_personne and retiree_le is null for update;
  if not found then
    raise exception 'hors_tribu' using errcode = '42501';
  end if;
  if v_app.est_admin and not exists (
    select 1 from public.appartenance a
    where a.tribu_id = p_tribu and a.personne_id <> p_personne
      and a.est_admin and a.retiree_le is null
  ) then
    raise exception 'dernier_admin' using errcode = '23514';
  end if;
  if exists (
    select 1 from public.droit d
    where d.tribu_id = p_tribu and d.personne_id = p_personne
      and d.role = 'responsable' and d.retire_le is null
      and cardinality(prive.responsables(d.enfant_id)) <= 1
  ) then
    raise exception 'dernier_responsable' using errcode = '23514';
  end if;

  for v_droit in
    select d.enfant_id from public.droit d
    where d.tribu_id = p_tribu and d.personne_id = p_personne and d.retire_le is null
  loop
    perform prive.retirer_droit(v_droit.enfant_id, p_personne);
  end loop;

  update public.invitation set annulee_le = now()
   where personne_id = p_personne and tribu_id = p_tribu
     and utilisee_le is null and annulee_le is null;
  update public.appartenance set retiree_le = now(), est_admin = false
   where tribu_id = p_tribu and personne_id = p_personne;
  perform prive.aviser(p_tribu, p_personne, 'retrait_tribu',
    jsonb_build_object('tribu', (select nom from public.tribu where id = p_tribu)));
end
$$;

-- Crée un enfant ; son créateur en devient responsable.
create function public.creer_enfant(
  p_tribu uuid, p_prenom text, p_couleur text default null, p_avatar jsonb default '{}'::jsonb
) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_enfant uuid;
begin
  if not prive.membre_tribu(p_tribu) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  insert into public.enfant (tribu_id, prenom, couleur, avatar)
  values (p_tribu, p_prenom, p_couleur, coalesce(p_avatar, '{}'::jsonb))
  returning id into v_enfant;
  insert into public.droit (tribu_id, enfant_id, personne_id, role)
  values (p_tribu, v_enfant, prive.moi(), 'responsable');
  return v_enfant;
end
$$;

create function public.creer_foyer(p_tribu uuid, p_nom text, p_couleur text default null)
returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_foyer uuid;
begin
  if not prive.membre_tribu(p_tribu) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  insert into public.foyer (tribu_id, nom, couleur, createur_id)
  values (p_tribu, p_nom, p_couleur, prive.moi())
  returning id into v_foyer;
  return v_foyer;
end
$$;

-- Lie (ou délie) un foyer à un enfant. Deux cas autorisés :
--   * le créateur du foyer, pour un enfant qu'il voit (il n'expose que son propre foyer) ;
--   * un responsable de l'enfant qui est aussi responsable d'un enfant déjà lié au foyer.
-- Un simple accompagnant ne peut donc pas exposer le foyer d'autrui à un autre enfant.
create function public.lier_foyer(p_foyer uuid, p_enfant uuid, p_lie boolean default true)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_foyer public.foyer;
  v_tribu_enfant uuid;
begin
  select * into v_foyer from public.foyer where id = p_foyer;
  select tribu_id into v_tribu_enfant from public.enfant where id = p_enfant;
  if v_foyer.id is null or v_tribu_enfant is null or not (
       (v_foyer.createur_id = prive.moi() and prive.membre_tribu(v_foyer.tribu_id)
        and prive.peut_voir(p_enfant))
    or (prive.peut_modifier(p_enfant) and exists (
          select 1 from public.foyer_enfant fe
          where fe.foyer_id = p_foyer and fe.retire_le is null
            and prive.peut_modifier(fe.enfant_id)))
  ) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  if v_foyer.tribu_id <> v_tribu_enfant then
    raise exception 'hors_tribu' using errcode = '42501';
  end if;
  if p_lie then
    insert into public.foyer_enfant (tribu_id, foyer_id, enfant_id)
    values (v_foyer.tribu_id, p_foyer, p_enfant)
    on conflict (foyer_id, enfant_id) do update set retire_le = null;
  else
    update public.foyer_enfant set retire_le = now()
     where foyer_id = p_foyer and enfant_id = p_enfant and retire_le is null;
  end if;
end
$$;

-- Peut-on inviter cette personne (sans compte) ? Règle commune à inviter et à
-- accepter_invitation (revérifiée à l'acceptation, pour l'invitant d'origine).
--   * personne cible : membre actif de la tribu, sans compte ;
--   * cible admin, ou cible sans aucun droit : réservé à un admin de la tribu ;
--   * cible avec des droits : l'invitant est responsable de chacun de ces enfants.
-- Ainsi personne ne réserve une place vide (ou d'admin) pour la remplir ensuite.
create function prive.peut_inviter(p_invitant uuid, p_tribu uuid, p_personne uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  with invitant as (
    select a.est_admin from public.appartenance a
    where a.tribu_id = p_tribu and a.personne_id = p_invitant and a.retiree_le is null
  ), cible as (
    select a.est_admin,
           exists (select 1 from public.droit d
                   where d.personne_id = p_personne and d.retire_le is null) as a_des_droits
    from public.appartenance a
    join public.personne p on p.id = a.personne_id and p.user_id is null
    where a.tribu_id = p_tribu and a.personne_id = p_personne and a.retiree_le is null
  )
  select coalesce((
    select case
      when c.est_admin or not c.a_des_droits then i.est_admin
      else not exists (
        select 1 from public.droit d
        where d.personne_id = p_personne and d.retire_le is null
          and prive.role_de(p_invitant, d.enfant_id) is distinct from 'responsable')
    end
    from invitant i, cible c
  ), false)
$$;

-- Crée une invitation pour relier un compte à une personne sans compte.
create function public.inviter(p_tribu uuid, p_personne uuid) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_jeton text;
begin
  if not prive.membre_tribu(p_tribu) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.appartenance a
    where a.tribu_id = p_tribu and a.personne_id = p_personne and a.retiree_le is null
  ) then
    raise exception 'hors_tribu' using errcode = '42501';
  end if;
  if exists (select 1 from public.personne p where p.id = p_personne and p.user_id is not null) then
    raise exception 'deja_inscrite' using errcode = '23505';
  end if;
  if not prive.peut_inviter(prive.moi(), p_tribu, p_personne) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;

  -- Remplace seulement les invitations précédentes du même invitant.
  update public.invitation set annulee_le = now()
   where personne_id = p_personne and cree_par = prive.moi()
     and utilisee_le is null and annulee_le is null;

  -- Deux UUID v4 : 244 bits aléatoires.
  v_jeton := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.invitation (jeton_hache, tribu_id, personne_id, cree_par, expire_le)
  values (sha256(convert_to(v_jeton, 'UTF8')), p_tribu, p_personne, prive.moi(),
          now() + interval '7 days');
  return v_jeton;
end
$$;

-- Accepte une invitation. Ne lève pas d'erreur pour un jeton invalide, afin de
-- garder la trace de la tentative : renvoie {"statut": ...}.
create function public.accepter_invitation(p_jeton text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_inv public.invitation;
  v_cible public.personne;
  v_existante uuid;
begin
  if auth.uid() is null then
    return jsonb_build_object('statut', 'non_connecte');
  end if;
  -- Limite par compte. Pas de limite globale : un inconnu pourrait bloquer toute la base,
  -- et un jeton de 244 bits ne se devine pas.
  if (select count(*) from public.tentative_invitation
       where user_id = auth.uid() and essai_le > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('statut', 'trop_de_tentatives');
  end if;

  select * into v_inv from public.invitation
   where jeton_hache = sha256(convert_to(coalesce(p_jeton, ''), 'UTF8'))
     and utilisee_le is null and annulee_le is null and expire_le > now()
   for update;
  if not found then
    insert into public.tentative_invitation (user_id) values (auth.uid());
    return jsonb_build_object('statut', 'jeton_invalide');
  end if;

  select * into v_cible from public.personne where id = v_inv.personne_id for update;
  if v_cible.user_id is not null then
    update public.invitation set annulee_le = now() where id = v_inv.id;
    return jsonb_build_object('statut', 'deja_inscrite');
  end if;
  -- L'invitation reste valable seulement si l'invitant pourrait encore la créer
  -- aujourd'hui (droits ou statut d'admin de la cible modifiés entre-temps).
  if not prive.peut_inviter(v_inv.cree_par, v_inv.tribu_id, v_cible.id) then
    update public.invitation set annulee_le = now() where id = v_inv.id;
    return jsonb_build_object('statut', 'invitation_perimee');
  end if;

  v_existante := prive.moi();
  if v_existante is null then
    update public.personne set user_id = auth.uid() where id = v_cible.id;
    v_existante := v_cible.id;
  else
    if exists (
      select 1 from public.appartenance a
      where a.tribu_id = v_inv.tribu_id and a.personne_id = v_existante and a.retiree_le is null
    ) then
      return jsonb_build_object('statut', 'deja_membre');
    end if;
    -- Fusion : la personne existante reprend la place de la personne invitée. Les
    -- déclencheurs sont suspendus : on déplace l'existant, on ne crée rien.
    perform set_config('tribu.fusion_en_cours', 'oui', true);
    insert into public.appartenance (tribu_id, personne_id, lien, est_admin)
    select a.tribu_id, v_existante, a.lien, a.est_admin
      from public.appartenance a where a.tribu_id = v_inv.tribu_id and a.personne_id = v_cible.id
    on conflict (tribu_id, personne_id)
    do update set retiree_le = null, lien = excluded.lien, est_admin = excluded.est_admin;
    insert into public.droit (tribu_id, enfant_id, personne_id, role, retire_le)
    select d.tribu_id, d.enfant_id, v_existante, d.role, d.retire_le
      from public.droit d where d.personne_id = v_cible.id
    on conflict (enfant_id, personne_id)
    do update set role = excluded.role, retire_le = excluded.retire_le, modifie_le = now();
    update public.activite set emmene_id = v_existante where emmene_id = v_cible.id;
    update public.activite set recupere_id = v_existante where recupere_id = v_cible.id;
    -- Même remplacement dans le modèle des séries d'activités (JSON, hors clé étrangère).
    update public.serie
       set modele = modele
         || case when prive.uuid_ou_nul(modele ->> 'emmene_id') = v_cible.id
                 then jsonb_build_object('emmene_id', v_existante) else '{}'::jsonb end
         || case when prive.uuid_ou_nul(modele ->> 'recupere_id') = v_cible.id
                 then jsonb_build_object('recupere_id', v_existante) else '{}'::jsonb end
     where nature = 'activite'
       and (prive.uuid_ou_nul(modele ->> 'emmene_id') = v_cible.id
            or prive.uuid_ou_nul(modele ->> 'recupere_id') = v_cible.id);
    update public.serie set cree_par = v_existante where cree_par = v_cible.id;
    update public.garde set cree_par = v_existante where cree_par = v_cible.id;
    update public.activite set cree_par = v_existante where cree_par = v_cible.id;
    update public.commentaire set auteur_id = v_existante where auteur_id = v_cible.id;
    update public.foyer set createur_id = v_existante where createur_id = v_cible.id;
    update public.notification set destinataire_id = v_existante where destinataire_id = v_cible.id;
    update public.invitation set personne_id = v_existante where personne_id = v_cible.id;
    delete from public.droit where personne_id = v_cible.id;
    delete from public.appartenance where personne_id = v_cible.id;
    delete from public.personne where id = v_cible.id;
    perform set_config('tribu.fusion_en_cours', '', true);
  end if;

  update public.invitation set utilisee_le = now() where id = v_inv.id;
  return jsonb_build_object('statut', 'ok', 'tribu_id', v_inv.tribu_id, 'personne_id', v_existante);
end
$$;

-- -----------------------------------------------------------------------------
-- Séries et découpage : fonctions d'aide (schéma prive, jamais accordées à l'API)
-- -----------------------------------------------------------------------------

-- Texte → uuid, ou null si le texte n'a pas la forme d'un identifiant (jamais d'erreur).
create function prive.uuid_ou_nul(p_texte text) returns uuid
language sql immutable set search_path = '' as $$
  select case
    when p_texte ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then p_texte::uuid
  end
$$;

-- Personnes qui emmènent et récupèrent, d'après le modèle d'une série d'activités.
create function prive.acteurs_modele(p_modele jsonb) returns uuid[]
language sql immutable set search_path = '' as $$
  select array[prive.uuid_ou_nul(p_modele ->> 'emmene_id'),
               prive.uuid_ou_nul(p_modele ->> 'recupere_id')]
$$;

-- Contrôle de cohérence d'une série et de ses occurrences ; renvoie les occurrences
-- triées par début. Rien n'est écrit. Le jour d'une occurrence se lit en heure de Paris
-- (l'appli calcule en Europe/Paris) : PGlite et Supabase connaissent les fuseaux nommés.
-- Hebdomadaire (p_frequence « semaine », p_rang_mois vide) : règles de la version 2.
-- Mensuel (p_frequence « mois ») : un rang (1 à 4, ou -1 pour le dernier), exactement un jour
-- de la semaine, intervalle 1 ; chaque occurrence commence ce jour-là de la semaine, à ce
-- rang du mois (rang r : quantième de 7r-6 à 7r ; dernier : plus de sept jours avant la fin du
-- mois exclus), au plus une par mois civil de Paris, et dure au plus 28 jours (écart minimal
-- entre deux occurrences mensuelles) à l'heure du mur.
-- Erreurs : serie_invalide et serie_trop_longue (errcode 22023, detail explicatif).
create function prive.verifier_serie(
  p_nature text, p_intervalle integer, p_jours integer[], p_debut_le date, p_fin_le date,
  p_modele jsonb, p_occurrences jsonb, p_a_partir timestamptz,
  p_frequence text, p_rang_mois integer
) returns table (occ_debut timestamptz, occ_fin timestamptz)
language plpgsql stable set search_path = '' as $$
declare
  v_nombre integer;
  v_debuts timestamptz[];
  v_fins timestamptz[];
  v_cle text;
  v_jour_paris date;
  v_premier date;
  v_nb_jours integer;
  v_quantieme integer;
  v_mois text;
  v_mois_precedent text;
  v_rang text;
  i integer;
begin
  if p_nature is null or p_nature not in ('garde', 'activite') then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Nature inconnue : garde ou activite attendu.';
  end if;
  if p_frequence is null or p_frequence not in ('semaine', 'mois') then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'La fréquence doit être « semaine » ou « mois ».';
  end if;
  if p_frequence = 'semaine' then
    if p_rang_mois is not null then
      raise exception 'serie_invalide' using errcode = '22023',
        detail = 'Le rang dans le mois ne vaut que pour une série mensuelle : il doit rester vide pour une série hebdomadaire.';
    end if;
  elsif p_rang_mois is null or p_rang_mois not in (1, 2, 3, 4, -1) then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Le rang dans le mois d''une série mensuelle est 1, 2, 3 ou 4, ou -1 pour le dernier.';
  end if;
  if p_intervalle is null or p_intervalle not in (1, 2) then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'L''intervalle doit être de 1 ou 2 semaines.';
  end if;
  if p_frequence = 'mois' and p_intervalle <> 1 then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Une série mensuelle n''a pas d''intervalle en semaines : l''intervalle doit être de 1.';
  end if;
  if p_jours is null or coalesce(array_ndims(p_jours), 1) <> 1
     or cardinality(p_jours) not between 1 and 7
     or exists (select 1 from unnest(p_jours) as j where j is null or j not between 1 and 7)
     or (select count(distinct j) from unnest(p_jours) as j) <> cardinality(p_jours) then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Les jours doivent être des entiers distincts de 1 à 7 (au moins un).';
  end if;
  if p_frequence = 'mois' and cardinality(p_jours) <> 1 then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Une série mensuelle compte exactement un jour de la semaine.';
  end if;

  if p_modele is null or jsonb_typeof(p_modele) <> 'object' or char_length(p_modele::text) > 2000 then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Le modèle doit être un objet JSON de 2 000 caractères au plus.';
  end if;
  if p_nature = 'garde' then
    if jsonb_typeof(p_modele -> 'foyer_id') is distinct from 'string'
       or prive.uuid_ou_nul(p_modele ->> 'foyer_id') is null then
      raise exception 'serie_invalide' using errcode = '22023',
        detail = 'Le modèle d''une garde exige un foyer_id (identifiant).';
    end if;
  else
    if jsonb_typeof(p_modele -> 'nom') is distinct from 'string'
       or char_length(p_modele ->> 'nom') not between 1 and 80 then
      raise exception 'serie_invalide' using errcode = '22023',
        detail = 'Le modèle d''une activité exige un nom de 1 à 80 caractères.';
    end if;
    if coalesce(jsonb_typeof(p_modele -> 'icone'), 'null') not in ('null', 'string')
       or char_length(p_modele ->> 'icone') > 16 then
      raise exception 'serie_invalide' using errcode = '22023',
        detail = 'L''icône du modèle doit être un texte de 16 caractères au plus.';
    end if;
    if coalesce(jsonb_typeof(p_modele -> 'lieu'), 'null') not in ('null', 'string')
       or char_length(p_modele ->> 'lieu') > 120 then
      raise exception 'serie_invalide' using errcode = '22023',
        detail = 'Le lieu du modèle doit être un texte de 120 caractères au plus.';
    end if;
    foreach v_cle in array array['emmene_id', 'recupere_id'] loop
      if coalesce(jsonb_typeof(p_modele -> v_cle), 'null') not in ('null', 'string')
         or (jsonb_typeof(p_modele -> v_cle) = 'string'
             and prive.uuid_ou_nul(p_modele ->> v_cle) is null) then
        raise exception 'serie_invalide' using errcode = '22023',
          detail = format('%s doit être un identifiant ou rester vide.', v_cle);
      end if;
    end loop;
  end if;

  if p_debut_le is null or p_fin_le is null or not isfinite(p_debut_le)
     or not isfinite(p_fin_le) or p_fin_le < p_debut_le then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Les dates de début et de fin sont obligatoires, la fin ne précède pas le début.';
  end if;
  if p_fin_le > (p_debut_le + interval '1 year')::date then
    raise exception 'serie_trop_longue' using errcode = '22023',
      detail = 'Une série ne dépasse pas 12 mois.';
  end if;

  if p_occurrences is null or jsonb_typeof(p_occurrences) <> 'array' then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Les occurrences doivent former un tableau JSON.';
  end if;
  v_nombre := jsonb_array_length(p_occurrences);
  if v_nombre < 1 or v_nombre > p_fin_le - p_debut_le + 1 then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Une série compte au moins une occurrence, et au plus une par jour de la période.';
  end if;
  -- Instants ISO avec fuseau explicite (Z ou +hh:mm) : jamais lus d'après le fuseau de la session.
  if exists (
    select 1 from jsonb_array_elements(p_occurrences) as e
    where jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e -> 'debut') is distinct from 'string'
       or jsonb_typeof(e -> 'fin') is distinct from 'string'
       or (e ->> 'debut') !~ '^\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?(Z|[+-]\\d{2}(:?\\d{2})?)$'
       or (e ->> 'fin') !~ '^\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?(Z|[+-]\\d{2}(:?\\d{2})?)$'
  ) then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Chaque occurrence est {"debut": ..., "fin": ...}, en ISO avec fuseau (Z ou +hh:mm).';
  end if;

  begin
    select array_agg(t.d), array_agg(t.f) into v_debuts, v_fins
    from (
      select (e ->> 'debut')::timestamptz as d, (e ->> 'fin')::timestamptz as f
      from jsonb_array_elements(p_occurrences) as e
      order by 1
    ) as t;
  exception when data_exception then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Une date d''occurrence est invalide.';
  end;

  if (select count(distinct d) from unnest(v_debuts) as d) <> v_nombre then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Deux occurrences ne commencent pas au même instant.';
  end if;
  for i in 1..v_nombre loop
    if v_fins[i] <= v_debuts[i] then
      raise exception 'serie_invalide' using errcode = '22023',
        detail = format('L''occurrence %s se termine avant son début.', i);
    end if;
    if p_frequence = 'mois' then
      -- Durée en jours calendaires de Paris : 28 jours au plus, l'écart minimal entre deux
      -- occurrences mensuelles (deux mois de même rang se suivent à 28 jours au plus près).
      if (v_fins[i] at time zone 'Europe/Paris') - (v_debuts[i] at time zone 'Europe/Paris')
         > make_interval(days => 28) then
        raise exception 'serie_invalide' using errcode = '22023',
          detail = format('L''occurrence %s dure plus de 28 jours, l''écart minimal entre deux occurrences d''une série mensuelle.', i);
      end if;
      v_jour_paris := (v_debuts[i] at time zone 'Europe/Paris')::date;
      if extract(isodow from v_jour_paris)::integer <> (select min(j) from unnest(p_jours) as j) then
        raise exception 'serie_invalide' using errcode = '22023',
          detail = format('L''occurrence %s ne commence pas le jour de la semaine de la série.', i);
      end if;
      v_quantieme := extract(day from v_jour_paris)::integer;
      v_premier := make_date(extract(year from v_jour_paris)::integer,
                             extract(month from v_jour_paris)::integer, 1);
      v_nb_jours := (v_premier + interval '1 month')::date - v_premier;
      if p_rang_mois = -1 then
        v_rang := 'dernier';
        if v_quantieme <= v_nb_jours - 7 then
          raise exception 'serie_invalide' using errcode = '22023',
            detail = format('L''occurrence %s ne commence pas au rang demandé dans le mois (%s).', i, v_rang);
        end if;
      else
        v_rang := case p_rang_mois when 1 then '1er' else p_rang_mois || 'e' end;
        if v_quantieme not between 7 * p_rang_mois - 6 and 7 * p_rang_mois then
          raise exception 'serie_invalide' using errcode = '22023',
            detail = format('L''occurrence %s ne commence pas au rang demandé dans le mois (%s).', i, v_rang);
        end if;
      end if;
      v_mois := to_char(v_jour_paris, 'YYYY-MM');
      if v_mois = v_mois_precedent then
        raise exception 'serie_invalide' using errcode = '22023',
          detail = format('Les occurrences %s et %s tombent le même mois : une série mensuelle n''en compte qu''une par mois.', i - 1, i);
      end if;
      v_mois_precedent := v_mois;
    elsif (v_fins[i] at time zone 'Europe/Paris') - (v_debuts[i] at time zone 'Europe/Paris')
          > make_interval(days => p_intervalle * 7) then
      -- Durée en jours calendaires de Paris : une semaine reste une semaine au changement d'heure.
      raise exception 'serie_invalide' using errcode = '22023',
        detail = format('L''occurrence %s dure plus que l''intervalle de la série.', i);
    end if;
    if (v_debuts[i] at time zone 'Europe/Paris')::date not between p_debut_le and p_fin_le then
      raise exception 'serie_invalide' using errcode = '22023',
        detail = format('L''occurrence %s commence hors de la période de la série.', i);
    end if;
    if p_a_partir is not null and v_debuts[i] < p_a_partir then
      raise exception 'serie_invalide' using errcode = '22023',
        detail = format('L''occurrence %s commence avant le point de départ de la modification.', i);
    end if;
  end loop;

  return query select t.d, t.f from unnest(v_debuts, v_fins) as t (d, f) order by t.d;
end
$$;

-- Verrouille une série après avoir vérifié que l'appelant est responsable de son enfant.
-- Série inconnue et droit manquant donnent la même erreur : rien n'est révélé.
-- Verrous, toujours dans cet ordre : enfant (for key share), puis série (for update).
-- definir_droit et retirer_membre prennent l'enfant for update avant de toucher droit,
-- activite et serie (retirer_droit) : une opération de série en cours les fait attendre, et
-- inversement, sans attente croisée face à eux. Cela ne vaut que face à eux : la fusion
-- (accepter_invitation) et deux opérations de série simultanées sur le même enfant peuvent
-- s'interbloquer ; Postgres annule alors l'une des deux (erreur 40P01, rien n'est enregistré
-- pour elle) et l'appli invite à réessayer. La ligne est relue après l'attente : si une autre
-- transaction l'a supprimée, c'est droit_insuffisant ; les droits sont revérifiés.
create function prive.verrouiller_serie(p_serie uuid) returns public.serie
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_enfant uuid;
  v_serie public.serie;
begin
  select enfant_id into v_enfant from public.serie where id = p_serie;
  if v_enfant is null or not prive.peut_modifier(v_enfant) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  perform 1 from public.enfant where id = v_enfant for key share;
  select * into v_serie from public.serie where id = p_serie for update;
  if not found or not prive.peut_modifier(v_enfant) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  return v_serie;
end
$$;

-- Supprime les occurrences attachées à la série dont le début est >= p_a_partir (jamais les
-- occurrences détachées ni celles d'avant), puis raccourcit la série ou la supprime s'il ne
-- lui reste aucune occurrence. La fin de série ne passe pas avant le jour de sa dernière
-- occurrence restante. Renvoie le nombre d'occurrences supprimées et les personnes à
-- prévenir (qui emmenaient ou récupéraient, et celles du modèle).
-- À appeler une fois la série verrouillée (prive.verrouiller_serie).
create function prive.tronquer_serie(
  p_serie uuid, p_a_partir timestamptz, out o_nombre integer, out o_acteurs uuid[]
)
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_serie public.serie;
  v_dernier date;
  v_fin date;
begin
  select * into v_serie from public.serie where id = p_serie;
  -- Défense en profondeur : la série est verrouillée par l'appelant, qui a déjà vérifié ce
  -- droit ; une série inconnue (enfant nul) est refusée de la même façon.
  if not prive.peut_modifier(v_serie.enfant_id) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  o_acteurs := '{}'::uuid[];
  if v_serie.nature = 'garde' then
    delete from public.garde where serie_id = p_serie and debut >= p_a_partir;
    get diagnostics o_nombre = row_count;
    select max((g.debut at time zone 'Europe/Paris')::date) into v_dernier
      from public.garde g where g.serie_id = p_serie;
  else
    select coalesce(array_agg(distinct x.personne), '{}'::uuid[]) into o_acteurs
      from (select a.emmene_id as personne from public.activite a
             where a.serie_id = p_serie and a.debut >= p_a_partir
            union
            select a.recupere_id from public.activite a
             where a.serie_id = p_serie and a.debut >= p_a_partir) as x
     where x.personne is not null;
    o_acteurs := o_acteurs || prive.acteurs_modele(v_serie.modele);
    delete from public.activite where serie_id = p_serie and debut >= p_a_partir;
    get diagnostics o_nombre = row_count;
    select max((a.debut at time zone 'Europe/Paris')::date) into v_dernier
      from public.activite a where a.serie_id = p_serie;
  end if;

  if v_dernier is null then
    delete from public.serie where id = p_serie;
  else
    v_fin := least(v_serie.fin_le,
                   greatest(v_serie.debut_le, (p_a_partir at time zone 'Europe/Paris')::date - 1, v_dernier));
    if v_fin < v_serie.fin_le then
      update public.serie set fin_le = v_fin where id = p_serie;
    end if;
  end if;
end
$$;

-- Crée une série et toutes ses occurrences, ou rien (une seule transaction). Les contrôles
-- de droits sont faits par l'appelant. Avant chaque garde, on cherche celle de l'enfant qui
-- la recoupe (y compris une occurrence déjà créée de la même série) : erreur chevauchement
-- (23P01), dont le detail nomme l'occurrence et la garde en cause. La contrainte
-- d'exclusion reste le juge en cas d'écritures concurrentes.
-- p_existant (rendre_repetable) : une garde ou une activité existante, hors série, qui devient
-- la première occurrence de la série : elle est réécrite d'après le modèle et la première
-- occurrence (la plus ancienne), son identifiant est conservé, et elle ne compte pas comme un
-- conflit pour son propre créneau. Vide pour une création ordinaire.
create function prive.creer_serie(
  p_tribu uuid, p_enfant uuid, p_nature text, p_intervalle integer, p_jours integer[],
  p_debut_le date, p_fin_le date, p_modele jsonb, p_occurrences jsonb, p_a_partir timestamptz,
  p_frequence text, p_rang_mois integer, p_existant uuid
) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_debuts timestamptz[];
  v_fins timestamptz[];
  v_serie uuid;
  v_conflit record;
  v_exclu uuid;
  i integer;
begin
  -- Défense en profondeur : les appelants ont déjà vérifié ce droit (les déclencheurs aussi,
  -- à chaque insertion), mais cette fonction écrit : elle ne s'en remet pas à eux.
  if not prive.peut_modifier(p_enfant) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  select array_agg(o.occ_debut order by o.occ_debut), array_agg(o.occ_fin order by o.occ_debut)
    into v_debuts, v_fins
    from prive.verifier_serie(p_nature, p_intervalle, p_jours, p_debut_le, p_fin_le,
                              p_modele, p_occurrences, p_a_partir, p_frequence, p_rang_mois) as o;

  insert into public.serie (tribu_id, enfant_id, nature, intervalle_semaines, jours,
                            debut_le, fin_le, modele, frequence, rang_mois)
  values (p_tribu, p_enfant, p_nature, p_intervalle, p_jours::smallint[],
          p_debut_le, p_fin_le, p_modele, p_frequence, p_rang_mois::smallint)
  returning id into v_serie;

  for i in 1..cardinality(v_debuts) loop
    v_exclu := case when i = 1 then p_existant end;
    if p_nature = 'garde' then
      select g.id, g.debut, g.fin, g.foyer_id, g.serie_id into v_conflit
        from public.garde g
       where g.enfant_id = p_enfant
         and g.id is distinct from v_exclu
         and tstzrange(g.debut, g.fin, '[)') && tstzrange(v_debuts[i], v_fins[i], '[)')
       order by g.debut
       limit 1;
      if found then
        raise exception 'chevauchement' using errcode = '23P01',
          detail = jsonb_build_object(
            'occurrence', jsonb_build_object('debut', v_debuts[i], 'fin', v_fins[i]),
            'garde', jsonb_build_object('id', v_conflit.id, 'debut', v_conflit.debut,
                                        'fin', v_conflit.fin, 'foyer_id', v_conflit.foyer_id),
            'meme_serie', v_conflit.serie_id is not distinct from v_serie)::text;
      end if;
      if v_exclu is not null then
        update public.garde
           set foyer_id = prive.uuid_ou_nul(p_modele ->> 'foyer_id'),
               debut = v_debuts[i], fin = v_fins[i], serie_id = v_serie
         where id = v_exclu and tribu_id = p_tribu and enfant_id = p_enfant and serie_id is null;
        if not found then
          raise exception 'droit_insuffisant' using errcode = '42501';
        end if;
      else
        insert into public.garde (tribu_id, enfant_id, foyer_id, debut, fin, serie_id)
        values (p_tribu, p_enfant, prive.uuid_ou_nul(p_modele ->> 'foyer_id'),
                v_debuts[i], v_fins[i], v_serie);
      end if;
    elsif v_exclu is not null then
      update public.activite
         set nom = p_modele ->> 'nom', icone = p_modele ->> 'icone', lieu = p_modele ->> 'lieu',
             debut = v_debuts[i], fin = v_fins[i],
             emmene_id = prive.uuid_ou_nul(p_modele ->> 'emmene_id'),
             recupere_id = prive.uuid_ou_nul(p_modele ->> 'recupere_id'), serie_id = v_serie
       where id = v_exclu and tribu_id = p_tribu and enfant_id = p_enfant and serie_id is null;
      if not found then
        raise exception 'droit_insuffisant' using errcode = '42501';
      end if;
    else
      insert into public.activite (tribu_id, enfant_id, nom, icone, lieu, debut, fin,
                                   emmene_id, recupere_id, serie_id)
      values (p_tribu, p_enfant, p_modele ->> 'nom', p_modele ->> 'icone', p_modele ->> 'lieu',
              v_debuts[i], v_fins[i], prive.uuid_ou_nul(p_modele ->> 'emmene_id'),
              prive.uuid_ou_nul(p_modele ->> 'recupere_id'), v_serie);
    end if;
  end loop;
  return v_serie;
end
$$;

-- -----------------------------------------------------------------------------
-- Séries et découpage (RPC). Pour chacune : enfant, série, garde ou élément inconnu(e) et droit
-- manquant donnent la même erreur droit_insuffisant, avant tout autre contrôle. Tout est
-- écrit dans une seule transaction (tout ou rien), avec UNE notification pour l'opération
-- (prive.ecriture_groupee suspend les notifications par ligne).
-- Erreurs : droit_insuffisant (42501), deja_en_serie (22023, rendre_repetable seulement),
-- serie_invalide et serie_trop_longue (22023, detail), chevauchement (23P01, detail JSON),
-- periode_hors_garde (22023), puis celles du déclencheur (foyer_non_lie, emmene_sans_droit,
-- recupere_sans_droit : 23514).
-- p_occurrences : [{"debut": "<ISO avec fuseau>", "fin": "<ISO avec fuseau>"}, ...].
-- p_frequence : « semaine » ou « mois » ; p_rang_mois : vide en hebdomadaire, en mensuel 1, 2,
-- 3 ou 4 (1er à 4e), ou -1 (dernier). Les deux ont une valeur par défaut : un appel à huit
-- arguments (appli d'avant, ou hebdomadaire) fonctionne toujours. Défaut de p_frequence :
-- « semaine » pour enregistrer_serie et rendre_repetable ; vide pour modifier_serie_a_partir
-- (« l'appelant ne connaît pas la fréquence » : hebdomadaire sur une série hebdomadaire, refus sur
-- une série mensuelle, voir cette fonction). Un p_frequence vide explicite reste refusé par
-- enregistrer_serie et rendre_repetable (serie_invalide).
-- -----------------------------------------------------------------------------

-- Crée une série et toutes ses occurrences ; renvoie l'identifiant de la série.
create function public.enregistrer_serie(
  p_enfant uuid, p_nature text, p_intervalle integer, p_jours integer[],
  p_debut_le date, p_fin_le date, p_modele jsonb, p_occurrences jsonb,
  p_frequence text default 'semaine', p_rang_mois integer default null
) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_tribu uuid;
  v_serie uuid;
begin
  select tribu_id into v_tribu from public.enfant where id = p_enfant;
  if v_tribu is null or not prive.peut_modifier(p_enfant) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  -- Verrou de l'enfant (for key share) : voir prive.verrouiller_serie pour l'ordre des
  -- verrous. Un retrait de droit simultané attend la fin de cette opération, ou la précède
  -- et fait refuser le trajet confié (emmene_sans_droit). Droits revérifiés après l'attente.
  perform 1 from public.enfant where id = p_enfant for key share;
  if not prive.peut_modifier(p_enfant) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;

  perform set_config('tribu.ecriture_groupee', 'oui', true);
  v_serie := prive.creer_serie(v_tribu, p_enfant, p_nature, p_intervalle, p_jours,
    p_debut_le, p_fin_le, p_modele, p_occurrences, null, p_frequence, p_rang_mois, null);
  perform set_config('tribu.ecriture_groupee', '', true);

  perform prive.notifier(v_tribu, p_enfant, 'serie_insert',
    jsonb_build_object('id', v_serie, 'auteur_id', prive.moi(),
                       'nombre', jsonb_array_length(p_occurrences)),
    prive.responsables(p_enfant)
      || case when p_nature = 'activite' then prive.acteurs_modele(p_modele) else '{}'::uuid[] end);
  return v_serie;
end
$$;

-- « Celle-ci et les suivantes » : la série d'origine est tronquée (occurrences attachées
-- dont le début est >= p_a_partir supprimées, jamais les détachées ni celles d'avant ; la
-- série est raccourcie, ou supprimée s'il ne lui reste rien) et une NOUVELLE série porte la
-- nouvelle règle (hebdomadaire ou mensuelle, quelle que soit celle de la série d'origine),
-- avec des occurrences qui commencent toutes à p_a_partir ou après.
-- Renvoie l'identifiant de la nouvelle série. Le chevauchement avec une garde détachée ou
-- étrangère refuse toute l'opération.
-- p_frequence vide (défaut) : l'appelant ne connaît pas la fréquence (appli d'avant la version
-- 3, qui appelle avec huit arguments). Série d'origine hebdomadaire : la nouvelle règle est
-- hebdomadaire, comme avant. Série d'origine mensuelle : refus serie_invalide, avant toute
-- écriture (et après le contrôle de droit), car cette appli la transformerait sans le dire en
-- série hebdomadaire. Un p_frequence explicite est accepté quelle que soit la série d'origine.
create function public.modifier_serie_a_partir(
  p_serie uuid, p_a_partir timestamptz, p_intervalle integer, p_jours integer[],
  p_debut_le date, p_fin_le date, p_modele jsonb, p_occurrences jsonb,
  p_frequence text default null, p_rang_mois integer default null
) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_serie public.serie;
  v_nouvelle uuid;
  v_troncature record;
  v_frequence text := p_frequence;
begin
  v_serie := prive.verrouiller_serie(p_serie);
  if p_frequence is null then
    if v_serie.frequence = 'mois' then
      raise exception 'serie_invalide' using errcode = '22023',
        detail = 'Cette série se répète tous les mois : cette version de Tribu ne sait pas la modifier. Fermez puis rouvrez Tribu pour charger la dernière version.';
    end if;
    v_frequence := 'semaine';
  end if;
  if p_a_partir is null or not isfinite(p_a_partir) then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Le point de départ de la modification est obligatoire (un instant précis).';
  end if;
  -- verrouiller_serie relit la série après l'attente du verrou. Un point de départ légitime
  -- est une occurrence de la série, donc jamais après sa fin : si une autre modification
  -- « celle-ci et les suivantes » vient de raccourcir la série, celle-ci est refusée au lieu
  -- de créer une seconde série.
  if (p_a_partir at time zone 'Europe/Paris')::date > v_serie.fin_le then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'La série a déjà été modifiée ou s''arrête avant cette date.';
  end if;

  perform set_config('tribu.ecriture_groupee', 'oui', true);
  select * into v_troncature from prive.tronquer_serie(p_serie, p_a_partir);
  v_nouvelle := prive.creer_serie(v_serie.tribu_id, v_serie.enfant_id, v_serie.nature,
    p_intervalle, p_jours, p_debut_le, p_fin_le, p_modele, p_occurrences, p_a_partir,
    v_frequence, p_rang_mois, null);
  perform set_config('tribu.ecriture_groupee', '', true);

  perform prive.notifier(v_serie.tribu_id, v_serie.enfant_id, 'serie_update',
    jsonb_build_object('id', v_nouvelle, 'auteur_id', prive.moi(),
                       'nombre', jsonb_array_length(p_occurrences)),
    prive.responsables(v_serie.enfant_id)
      || v_troncature.o_acteurs
      || case when v_serie.nature = 'activite' then prive.acteurs_modele(p_modele) else '{}'::uuid[] end);
  return v_nouvelle;
end
$$;

-- Rend répétable une garde ou une activité existante, hors série : l'élément devient la
-- première occurrence (la plus ancienne de p_occurrences) d'une nouvelle série, les suivantes
-- sont créées, tout ou rien. L'identifiant de l'élément est conservé (ses commentaires aussi).
-- Tout ce que la saisie a modifié en même temps s'applique : l'élément est réécrit d'après le
-- modèle et la première occurrence (garde : foyer ; activité : nom, icône, lieu, qui emmène,
-- qui récupère ; créneau : celui de l'occurrence). Le résultat est celui d'une série créée
-- neuve, sauf que la première occurrence garde l'identifiant de l'élément.
-- Ordre des contrôles : (1) droit (nature inconnue, élément inconnu et droit manquant :
-- droit_insuffisant, rien n'est révélé), (2) élément déjà rattaché à une série : deja_en_serie
-- (arrête aussi un second envoi après une issue incertaine), (3) validation de la règle,
-- (4) chevauchement (garde : le nouveau créneau de l'élément, en l'excluant lui-même, puis
-- chaque occurrence suivante), (5) contrôles du déclencheur.
-- Une seule notification, serie_insert, aux responsables, aux personnes du modèle et à celles
-- qui emmenaient ou récupéraient l'élément avant sa réécriture (comme une modification
-- ordinaire, voir prive.apres_ecriture : anciennes et nouvelles personnes d'une activité).
-- Contenu : {id (la série), auteur_id, nombre, element_id (l'élément réécrit : il garde son
-- identifiant), nature}. Sans element_id, le destinataire lirait « série créée » alors qu'une
-- garde existante a changé de foyer ou de créneau.
create function public.rendre_repetable(
  p_nature text, p_element uuid, p_intervalle integer, p_jours integer[],
  p_debut_le date, p_fin_le date, p_modele jsonb, p_occurrences jsonb,
  p_frequence text default 'semaine', p_rang_mois integer default null
) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_enfant uuid;
  v_tribu uuid;
  v_garde public.garde;
  v_activite public.activite;
  v_trouve boolean;
  v_en_serie uuid;
  v_avant uuid[] := '{}'::uuid[];
  v_serie uuid;
begin
  if p_nature = 'garde' then
    select enfant_id into v_enfant from public.garde where id = p_element;
  elsif p_nature = 'activite' then
    select enfant_id into v_enfant from public.activite where id = p_element;
  end if;
  if v_enfant is null or not prive.peut_modifier(v_enfant) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  -- Verrous, dans l'ordre de prive.verrouiller_serie : enfant (for key share), puis la ligne
  -- de l'élément (for update). Elle est relue après l'attente : si une autre transaction l'a
  -- supprimée, c'est droit_insuffisant ; les droits sont revérifiés.
  perform 1 from public.enfant where id = v_enfant for key share;
  if p_nature = 'garde' then
    select * into v_garde from public.garde where id = p_element for update;
    v_trouve := found;
    v_tribu := v_garde.tribu_id;
    v_en_serie := v_garde.serie_id;
  else
    select * into v_activite from public.activite where id = p_element for update;
    v_trouve := found;
    v_tribu := v_activite.tribu_id;
    v_en_serie := v_activite.serie_id;
    v_avant := array[v_activite.emmene_id, v_activite.recupere_id];
  end if;
  if not v_trouve or not prive.peut_modifier(v_enfant) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  if v_en_serie is not null then
    raise exception 'deja_en_serie' using errcode = '22023',
      detail = 'Cet élément fait déjà partie d''une série : il ne peut pas être rendu répétable une seconde fois.';
  end if;

  perform set_config('tribu.ecriture_groupee', 'oui', true);
  v_serie := prive.creer_serie(v_tribu, v_enfant, p_nature, p_intervalle, p_jours,
    p_debut_le, p_fin_le, p_modele, p_occurrences, null, p_frequence, p_rang_mois, p_element);
  perform set_config('tribu.ecriture_groupee', '', true);

  perform prive.notifier(v_tribu, v_enfant, 'serie_insert',
    jsonb_build_object('id', v_serie, 'auteur_id', prive.moi(),
                       'nombre', jsonb_array_length(p_occurrences),
                       'element_id', p_element, 'nature', p_nature),
    prive.responsables(v_enfant)
      || case when p_nature = 'activite' then prive.acteurs_modele(p_modele) || v_avant
              else '{}'::uuid[] end);
  return v_serie;
end
$$;

-- Supprime les occurrences d'une série à partir de p_a_partir (même règle que ci-dessus).
-- Aucune notification si rien n'a été supprimé.
create function public.supprimer_serie_a_partir(p_serie uuid, p_a_partir timestamptz)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_serie public.serie;
  v_troncature record;
begin
  v_serie := prive.verrouiller_serie(p_serie);
  if p_a_partir is null or not isfinite(p_a_partir) then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'Le point de départ de la suppression est obligatoire (un instant précis).';
  end if;
  -- Même règle que modifier_serie_a_partir (série déjà raccourcie par une autre opération).
  if (p_a_partir at time zone 'Europe/Paris')::date > v_serie.fin_le then
    raise exception 'serie_invalide' using errcode = '22023',
      detail = 'La série a déjà été modifiée ou s''arrête avant cette date.';
  end if;

  perform set_config('tribu.ecriture_groupee', 'oui', true);
  select * into v_troncature from prive.tronquer_serie(p_serie, p_a_partir);
  perform set_config('tribu.ecriture_groupee', '', true);

  if v_troncature.o_nombre > 0 then
    perform prive.notifier(v_serie.tribu_id, v_serie.enfant_id, 'serie_delete',
      jsonb_build_object('id', p_serie, 'auteur_id', prive.moi(), 'nombre', v_troncature.o_nombre),
      prive.responsables(v_serie.enfant_id) || v_troncature.o_acteurs);
  end if;
end
$$;

-- « Seulement une période » d'une garde de plusieurs jours : la garde [D, F[ est découpée
-- en avant [D, p_debut[ / période [p_debut, p_fin[ au foyer p_foyer / après [p_fin, F[.
-- Les morceaux hors période gardent le foyer d'origine. La ligne d'origine (son identifiant,
-- donc ses commentaires) reste un morceau d'origine : « avant » s'il existe, sinon « après ».
-- Tous les morceaux sont détachés de leur série. Si la période couvre toute la garde, seul
-- le foyer change (identifiant gardé, garde détachée de sa série).
-- Renvoie {"avant": id|null, "periode": id, "apres": id|null}.
create function public.modifier_periode_garde(
  p_garde uuid, p_debut timestamptz, p_fin timestamptz, p_foyer uuid
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_enfant uuid;
  v_garde public.garde;
  v_avant uuid;
  v_periode uuid;
  v_apres uuid;
  v_morceaux integer;
begin
  select enfant_id into v_enfant from public.garde where id = p_garde;
  if v_enfant is null or not prive.peut_modifier(v_enfant) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  -- Verrous dans l'ordre de prive.verrouiller_serie : enfant (for key share), puis garde.
  perform 1 from public.enfant where id = v_enfant for key share;
  select * into v_garde from public.garde where id = p_garde for update;
  if not found or not prive.peut_modifier(v_enfant) then
    raise exception 'droit_insuffisant' using errcode = '42501';
  end if;
  if p_debut is null or p_fin is null or not isfinite(p_debut) or not isfinite(p_fin)
     or not (v_garde.debut <= p_debut and p_debut < p_fin and p_fin <= v_garde.fin) then
    raise exception 'periode_hors_garde' using errcode = '22023',
      detail = 'La période est vide ou sort de la garde.';
  end if;

  if p_debut = v_garde.debut and p_fin = v_garde.fin then
    update public.garde set foyer_id = p_foyer, serie_id = null where id = p_garde;
    return jsonb_build_object('avant', null, 'periode', p_garde, 'apres', null);
  end if;

  -- On réduit toujours la ligne d'origine avant d'insérer : l'exclusion n'est jamais violée.
  perform set_config('tribu.ecriture_groupee', 'oui', true);
  if p_debut > v_garde.debut then
    update public.garde set fin = p_debut, serie_id = null where id = p_garde;
    v_avant := p_garde;
    insert into public.garde (tribu_id, enfant_id, foyer_id, debut, fin)
    values (v_garde.tribu_id, v_enfant, p_foyer, p_debut, p_fin)
    returning id into v_periode;
    v_morceaux := 2;
    if p_fin < v_garde.fin then
      insert into public.garde (tribu_id, enfant_id, foyer_id, debut, fin)
      values (v_garde.tribu_id, v_enfant, v_garde.foyer_id, p_fin, v_garde.fin)
      returning id into v_apres;
      v_morceaux := 3;
    end if;
  else
    update public.garde set debut = p_fin, serie_id = null where id = p_garde;
    v_apres := p_garde;
    insert into public.garde (tribu_id, enfant_id, foyer_id, debut, fin)
    values (v_garde.tribu_id, v_enfant, p_foyer, p_debut, p_fin)
    returning id into v_periode;
    v_morceaux := 2;
  end if;
  perform set_config('tribu.ecriture_groupee', '', true);

  perform prive.notifier(v_garde.tribu_id, v_enfant, 'garde_decoupee',
    jsonb_build_object('id', v_periode, 'auteur_id', prive.moi(), 'nombre', v_morceaux),
    prive.responsables(v_enfant));
  return jsonb_build_object('avant', v_avant, 'periode', v_periode, 'apres', v_apres);
end
$$;

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------

alter table public.personne enable row level security;
alter table public.installation enable row level security;
alter table public.tribu enable row level security;
alter table public.appartenance enable row level security;
alter table public.enfant enable row level security;
alter table public.droit enable row level security;
alter table public.foyer enable row level security;
alter table public.foyer_enfant enable row level security;
alter table public.serie enable row level security;
alter table public.garde enable row level security;
alter table public.activite enable row level security;
alter table public.commentaire enable row level security;
alter table public.notification enable row level security;
alter table public.invitation enable row level security;
alter table public.tentative_invitation enable row level security;

-- installation, invitation, tentative_invitation : aucune règle, donc aucun accès direct.

create policy lire on public.personne for select to authenticated
  using (prive.personne_visible(id));
create policy modifier on public.personne for update to authenticated
  using (id = prive.moi() or prive.admin_de_personne_sans_compte(id))
  with check (id = prive.moi() or prive.admin_de_personne_sans_compte(id));

create policy lire on public.tribu for select to authenticated
  using (prive.membre_tribu(id));
create policy modifier on public.tribu for update to authenticated
  using (prive.admin_tribu(id)) with check (prive.admin_tribu(id));

create policy lire on public.appartenance for select to authenticated
  using (prive.membre_tribu(tribu_id)
         and (prive.admin_tribu(tribu_id) or prive.personne_visible(personne_id)));

create policy lire on public.enfant for select to authenticated
  using (prive.peut_voir(id));
create policy modifier on public.enfant for update to authenticated
  using (prive.role_sur(id) = 'responsable') with check (prive.role_sur(id) = 'responsable');

create policy lire on public.droit for select to authenticated
  using (prive.peut_voir(enfant_id));

create policy lire on public.foyer for select to authenticated
  using (prive.foyer_visible(id));
create policy modifier on public.foyer for update to authenticated
  using (createur_id = prive.moi() and prive.membre_tribu(tribu_id))
  with check (createur_id = prive.moi() and prive.membre_tribu(tribu_id));

create policy lire on public.foyer_enfant for select to authenticated
  using (prive.peut_voir(enfant_id));

create policy lire on public.serie for select to authenticated
  using (prive.peut_voir(enfant_id));
create policy creer on public.serie for insert to authenticated
  with check (prive.peut_modifier(enfant_id));
create policy modifier on public.serie for update to authenticated
  using (prive.peut_modifier(enfant_id)) with check (prive.peut_modifier(enfant_id));
create policy supprimer on public.serie for delete to authenticated
  using (prive.peut_modifier(enfant_id));

create policy lire on public.garde for select to authenticated
  using (prive.peut_voir(enfant_id));
create policy creer on public.garde for insert to authenticated
  with check (prive.peut_modifier(enfant_id));
create policy modifier on public.garde for update to authenticated
  using (prive.peut_modifier(enfant_id)) with check (prive.peut_modifier(enfant_id));
create policy supprimer on public.garde for delete to authenticated
  using (prive.peut_modifier(enfant_id));

create policy lire on public.activite for select to authenticated
  using (prive.peut_voir(enfant_id));
create policy creer on public.activite for insert to authenticated
  with check (prive.peut_modifier(enfant_id));
create policy modifier on public.activite for update to authenticated
  using (prive.peut_modifier(enfant_id)) with check (prive.peut_modifier(enfant_id));
create policy supprimer on public.activite for delete to authenticated
  using (prive.peut_modifier(enfant_id));

create policy lire on public.commentaire for select to authenticated
  using (prive.peut_voir(enfant_id));
create policy creer on public.commentaire for insert to authenticated
  with check (prive.peut_voir(enfant_id));
create policy modifier on public.commentaire for update to authenticated
  using (auteur_id = prive.moi() and prive.peut_voir(enfant_id))
  with check (auteur_id = prive.moi() and prive.peut_voir(enfant_id));
create policy supprimer on public.commentaire for delete to authenticated
  using (auteur_id = prive.moi());

-- Une personne retirée ne relit plus les notifications d'un enfant qu'elle ne voit plus ;
-- elle garde les avis sans enfant (avis de retrait).
create policy lire on public.notification for select to authenticated
  using (destinataire_id = prive.moi() and (enfant_id is null or prive.peut_voir(enfant_id)));
create policy marquer_lue on public.notification for update to authenticated
  using (destinataire_id = prive.moi()) with check (destinataire_id = prive.moi());

-- -----------------------------------------------------------------------------
-- Privilèges : on retire tout ce que Supabase accorde par défaut, puis on
-- n'accorde que le nécessaire, colonne par colonne pour les modifications.
-- -----------------------------------------------------------------------------

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;
revoke execute on all functions in schema prive from public, anon, authenticated;
-- Les règles RLS appellent ces fonctions avec les droits de l'utilisateur : lui seul
-- peut les exécuter, et elles ne font que lire. Les fonctions qui écrivent (aviser,
-- notifier, retirer_droit…) restent inaccessibles, même si le schéma était exposé.
grant execute on function
  prive.moi(), prive.membre_tribu(uuid), prive.admin_tribu(uuid), prive.role_sur(uuid),
  prive.peut_voir(uuid), prive.peut_modifier(uuid), prive.personne_visible(uuid),
  prive.admin_de_personne_sans_compte(uuid), prive.foyer_visible(uuid)
to authenticated;

-- personne.user_id n'est pas lisible : a_un_compte suffit à l'appli.
grant select (id, nom, avatar, couleur, a_un_compte, cree_le) on public.personne to authenticated;
grant select on
  public.tribu, public.appartenance, public.enfant, public.droit,
  public.foyer, public.foyer_enfant, public.serie, public.garde, public.activite,
  public.commentaire, public.notification
to authenticated;

grant update (nom, avatar, couleur) on public.personne to authenticated;
grant update (nom, couleur, embleme, archivee_le) on public.tribu to authenticated;
grant update (prenom, couleur, avatar, archive_le) on public.enfant to authenticated;
grant update (nom, couleur) on public.foyer to authenticated;
grant insert (tribu_id, enfant_id, nature, intervalle_semaines, jours, debut_le, fin_le, modele),
      update (intervalle_semaines, jours, debut_le, fin_le, modele), delete
  on public.serie to authenticated;
grant insert (tribu_id, enfant_id, foyer_id, debut, fin, serie_id),
      update (foyer_id, debut, fin, serie_id), delete
  on public.garde to authenticated;
grant insert (tribu_id, enfant_id, nom, icone, lieu, debut, fin, emmene_id, recupere_id, serie_id),
      update (nom, icone, lieu, debut, fin, emmene_id, recupere_id, serie_id), delete
  on public.activite to authenticated;
grant insert (tribu_id, enfant_id, garde_id, activite_id, jour, texte), update (texte), delete
  on public.commentaire to authenticated;
grant update (lu_le) on public.notification to authenticated;

grant execute on function public.version_schema() to anon, authenticated;
grant execute on function
  public.moi(),
  public.initialiser_installation(text, text),
  public.creer_tribu(text, text, text),
  public.creer_personne(uuid, text, text, text),
  public.modifier_appartenance(uuid, uuid, text, boolean),
  public.definir_droit(uuid, uuid, text),
  public.retirer_membre(uuid, uuid),
  public.creer_enfant(uuid, text, text, jsonb),
  public.creer_foyer(uuid, text, text),
  public.lier_foyer(uuid, uuid, boolean),
  public.inviter(uuid, uuid),
  public.accepter_invitation(text),
  public.enregistrer_serie(uuid, text, integer, integer[], date, date, jsonb, jsonb, text, integer),
  public.modifier_serie_a_partir(uuid, timestamptz, integer, integer[], date, date, jsonb, jsonb,
                                 text, integer),
  public.rendre_repetable(text, uuid, integer, integer[], date, date, jsonb, jsonb, text, integer),
  public.supprimer_serie_a_partir(uuid, timestamptz),
  public.modifier_periode_garde(uuid, timestamptz, timestamptz, uuid)
to authenticated;

-- -----------------------------------------------------------------------------
-- Temps réel : seules les notifications sont publiées (les suppressions ne sont
-- pas filtrées par la RLS dans Supabase Realtime).
-- -----------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.notification;
  end if;
end
$$;

-- -----------------------------------------------------------------------------
-- Installation : version du schéma et empreinte du code d'initialisation.
-- -----------------------------------------------------------------------------

insert into public.installation (version_schema, code_hache)
values (3, decode('__CODE_HACHE__', 'hex'));

commit;
`;export{e as default};