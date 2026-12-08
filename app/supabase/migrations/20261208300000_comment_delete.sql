-- Slet kommentarer (hold fingeren på kommentaren): man må slette sine egne kommentarer,
-- alle kommentarer på sine egne opslag, og – for sider – kommentarer på sidens opslag og kommentarer skrevet som siden.

drop policy if exists "comments: slet" on public.comments;
create policy "comments: slet" on public.comments for delete to authenticated
  using (
    author_id = auth.uid()
    or exists (select 1 from posts p where p.id = post_id and p.author_id = auth.uid())
    or exists (select 1 from posts p where p.id = post_id and p.page_id is not null and public.is_page_admin(p.page_id, auth.uid()))
    or (page_id is not null and public.is_page_admin(page_id, auth.uid()))
  );
