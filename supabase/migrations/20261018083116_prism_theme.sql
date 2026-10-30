-- Chat themes: Notebook is retired (owner, 18 Oct 2026) and Prism takes its place. Anyone on Notebook
-- goes back to Inloop, the default. The keys are CHAT_THEMES in lib/types.ts.

update public.profiles set chat_theme = 'inloop' where chat_theme = 'notebook';

alter table public.profiles drop constraint profiles_chat_theme_check,
  add constraint profiles_chat_theme_check check (chat_theme in ('inloop', 'indigo', 'thread', 'midnight',
    'aubergine', 'prism', 'monsoon', 'marigold', 'graphite', 'sky', 'forest', 'dusk'));

-- As in 20261018052015_chat_style_and_overview.sql, with Prism in Notebook's place.
create or replace function public.set_my_chat_style(p_theme text, p_bg text, p_path text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_old text;
begin
  if (select private.my_role()) is null then
    raise exception using errcode = '42501', message = 'You can only change your own chat.';
  elsif p_theme is null or p_theme not in ('inloop', 'indigo', 'thread', 'midnight', 'aubergine', 'prism', 'monsoon',
    'marigold', 'graphite', 'sky', 'forest', 'dusk') then
    raise exception using errcode = '22023', message = 'Choose one of the chat themes.';
  elsif p_bg is null or p_bg not in ('none', 'lotus', 'himalaya', 'hills', 'sea', 'own') then
    raise exception using errcode = '22023', message = 'Choose one of the chat backgrounds.';
  elsif p_bg = 'own' and p_path is null then
    raise exception using errcode = '22023', message = 'Add a photo to use your own background.';
  elsif p_bg <> 'own' and p_path is not null then
    raise exception using errcode = '22023', message = 'Only your own background takes a photo.';
  elsif split_part(p_path, '/', 1) <> (select auth.uid())::text then
    raise exception using errcode = '42501', message = 'You can only use a photo from your own folder.';
  elsif p_path !~ '^[0-9a-f-]{36}/chat-bg-[0-9a-f-]{36}\.jpg$' then
    raise exception using errcode = '22023', message = 'That photo can’t be used. Add it again.';
  end if;
  select chat_bg_path into v_old from public.profiles where id = (select auth.uid()) for update;
  update public.profiles set chat_theme = p_theme, chat_bg = p_bg, chat_bg_path = p_path where id = (select auth.uid());
  return nullif(v_old, p_path);
end $$;
