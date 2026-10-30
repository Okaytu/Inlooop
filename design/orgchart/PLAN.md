# Phase 10b: org chart (Orbit), layers, departments, owner

Approved by the owner on 18 Oct 2026. The canvas is https://claude.ai/artifact/Spf452p55ADXeyuicKX94k; build from its Orbit D1 boards (OrbitScale, OrbitLayers, OrbitEdit), DepartmentsGrid and Phone.

## What the owner decided
- **Team page tabs:** People (today's list) · Org chart · Departments. The page stays Top management only.
- **Org chart = Orbit:** the centre is Top management and each ring out is the next layer.
  - Teams sit in their leader's slice.
  - Drag a face to a ring. It **stays exactly where it's dropped** (its angle is saved) and reports to the nearest face in the nearest ring inside. Nobody else moves.
  - Anyone the moved person led who would now be level with them, or inside them, moves to the nearest face inside them.
  - **Tap a face:** it lights up its chain (managers up to the centre, everyone under them) and everything else dims.
  - **Department chips:** light up a department's members, joined by dashed "constellation" lines.
  - **Search** dims everyone who doesn't match.
  - **Side panel:** the selected person's layer, who they report to, their departments, and their chain.
  - Every change saves at once, with **Undo** on the toast.
- **Your own layers:** add, rename, reorder (the centre layer stays first) and remove (empty layers only).
  - When you add a layer, you choose what its people can do:
    - like **Middle**: see their direct reports' tasks and give work within their chain;
    - like **Lower**: see the tasks they give and get.
  - Only the centre layer is Top.
  - Going outward, a layer's permission level never goes back up (Top, then Middle-like layers, then Lower-like layers).
- **"Not placed yet" tray:** people with no layer (invited with "Place later"). Drag them onto a ring.
- **Owner:** one person (today, the earliest Top management account: Nit). The owner:
  - is always in the centre layer;
  - is the only one who moves Top management people, or moves anyone into Top;
  - can't be deactivated;
  - can hand ownership to another Top manager (`transfer_ownership`).
  - Top managers can't move each other or themselves.
- **Departments:** many-to-many, with at most one lead per department.
  - In the grid, a circle cycles: out → in (dark) → lead (red) → out.
  - Departments don't change who sees which task.
- **Phones:** an indented list by reporting line, grouped by layer. Tapping a person opens a bottom sheet with layer, reports to and departments. No orbit on phones.
- **Design:**
  - tokens only;
  - no blue rings: focus and selection are 1px `ink-2`;
  - the Top, Middle and Lower rings use the blue, green and yellow tints;
  - custom layers alternate `field` and `tray` with ink labels.

## Database (one migration; plain Postgres)
**`public.levels`**
- Columns: `id uuid pk`, `name text not null check (1..40 chars)`, `position int not null unique`, `tier text not null check (tier in ('top_management','manager','employee'))`, `created_at`.
- Seed: Top management (0, top_management), Middle management (1, manager), Lower management (2, employee).
- Rules: position 0 is always tier top_management, and no other layer may be top_management. Tiers never increase outward. Both are checked by `save_levels`.
- Access: RLS select for active signed-in people; no direct writes.

**`public.profiles` gains**
- `level_id uuid null references levels(id)`. Null means not placed yet (the tray).
- `orbit_angle real null`: degrees, where the face was dropped. Null means use the automatic layout.
- `is_owner boolean not null default false`, with a unique partial index `where is_owner`.
- Extend the column-level select grant on profiles to these three columns (since Phase 9 the grant is per column).

**Migration of existing data**
- Each person's `level_id` becomes the seeded layer for their role.
- `is_owner = true` for the earliest-created active top_management profile.

**Profile guard (update the existing before-update trigger)**
- When `level_id` is set, `role := levels.tier` (the layer decides the permissions).
- **Manager rule, by layer:** when both have layers, the manager's layer position must be lower (nearer the centre) than the person's. Otherwise keep today's rank rule.
- Someone on layer 0 has no manager.
- Owner rules:
  - the owner must stay on layer 0 and can't stop being Top;
  - only the owner may change a top_management person's layer or manager, or move someone onto layer 0;
  - `is_owner` changes only through `transfer_ownership`.

**`public.departments`** (`id`, `name` unique case-insensitive, 1–40 chars, `created_at`) and **`public.department_members`** (`department_id`, `user_id`, `is_lead bool`, primary key on both).
- A unique partial index allows one lead per department.
- Members are removed with the department (cascade).
- RLS select for active signed-in people.

**Functions** (security definer, `search_path ''`, active-caller checks inside; all refuse anyone below Top management)
- `org_chart() returns jsonb` (invoker), giving:
  - `levels [{id,name,position,tier,count}]`;
  - `people [{id,full_name,avatar_path,role,level_id,manager_id,orbit_angle,is_owner,status,departments:[{id,is_lead}]}]` for active people;
  - `departments [{id,name}]`.
- `move_people(p_moves jsonb) returns void`. The moves are `[{user, level (uuid or null), manager (uuid or null), angle (real or null)}]`.
  - They apply in one transaction, so a move and its knock-on reassignments land together or not at all.
  - Each row is checked by the guard. The caller must be Top management, and owner rules apply.
  - A layer of null puts the person back in the tray, with no manager.
- `save_levels(p_levels jsonb) returns void`. The list is full and ordered: `[{id (null = new), name, tier}]`.
  - Positions are rewritten to match the list order.
  - A layer missing from the list is deleted, and only if it is empty.
  - The tier rules above are enforced.
  - Owner or Top management.
- `create_department(p_name)`, `rename_department(p_id, p_name)`, `delete_department(p_id)` and `set_department_member(p_department, p_user, p_state in ('out','member','lead'))`. Making someone lead replaces the old lead, who stays a member.
- `transfer_ownership(p_user)`: only the owner, and only to an active person on layer 0.
- `deactivate_user`: refuse the owner. Department memberships stay, so history is kept, but the org chart lists active people only.

**Tests:** extend `supabase/tests/rls.sql`. Cover:
- reading and writing levels and departments for each role;
- the owner rules;
- the manager-must-be-inside rule, across a custom layer;
- the tier set by layer;
- `move_people` landing atomically;
- the one-lead rule, and leads moving;
- the column grant on profiles;
- that an employee can't call any of the functions.

## App
- `lib/types.ts`: `Level`, `Department`, `OrgPerson`, `OrgChart`.
- `lib/data/people.ts`: `getOrgChart`, `movePeople`, `saveLevels`, the department functions and `transferOwnership`.
- `app/(app)/team/actions.ts`: matching server actions, with inputs validated.
- `components/OrgOrbit.tsx` (desktop), `components/OrgList.tsx` (phones) and `components/DepartmentsGrid.tsx`.
- In `TeamScreen.tsx`: the tabs, and the invite form choosing a **layer** ("Place later" puts them in the tray) instead of a role.
- Tests: two-browser end to end on throwaway qa.* accounts. Drag in Chromium (HTML5 drag and drop), phones in WebKit.
