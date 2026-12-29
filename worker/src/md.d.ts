// Les fichiers .md sont intégrés au Worker comme texte (règle « Text » de wrangler.toml).
declare module "*.md" {
  const content: string;
  export default content;
}
