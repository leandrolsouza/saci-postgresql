# Publicação para Windows x64

Use versões estáveis no formato SemVer. Incremente o patch para correções, o minor para funcionalidades e o major para mudanças incompatíveis. Durante a fase 0.x, destaque mudanças incompatíveis nas notas da versão.

1. Atualize a versão com `npm version X.Y.Z --no-git-tag-version` e ajuste `src-tauri/Cargo.toml` e `src-tauri/tauri.conf.json`. Execute `cargo check --manifest-path src-tauri/Cargo.toml` para atualizar o Cargo.lock. Inclua os dois arquivos de lock no commit.
2. Envie o commit para main e confira a CI. Crie uma tag inédita com `git tag -a vX.Y.Z -m "Saci PostgreSQL X.Y.Z"` e envie com `git push origin vX.Y.Z`.
3. Acompanhe **Windows release** no GitHub Actions. A publicação aguarda os testes e a geração do instalador NSIS assinado. Confira o instalador, a assinatura, SHA256SUMS.txt e latest.json na release. Teste a atualização a partir da versão anterior. Para corrigir uma versão publicada, publique uma versão superior.

Mantenha a chave privada e a senha em backup seguro fora do Git. Configure os segredos de Actions `TAURI_SIGNING_PRIVATE_KEY` (conteúdo da chave) e `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. A chave pública fica em `src-tauri/tauri.conf.json`. Trocar a chave sem uma versão de transição assinada pela chave anterior impede que instalações existentes validem a próxima atualização. A assinatura do updater é independente do certificado Authenticode.

Para compilar localmente sem gerar o instalador, use `npx tauri build --no-bundle`. O modo de desenvolvimento não instala atualizações.

No Windows x64, `tauri dev` e `tauri build` executam `npm run prepare:pg` automaticamente. A primeira execução baixa o ZIP da [EDB](https://www.enterprisedb.com/download-postgresql-binaries) para `target/`. O script confere o SHA-256, extrai os clientes, DLLs e licenças e copia o runtime redistribuível do Visual Studio. Mantenha a pasta `pg-tools` ao lado do executável ao testar sem instalador.

Ao atualizar o PostgreSQL, confira o SHA-256 publicado pela EDB, revise as dependências com `dumpbin /dependents` e atualize `scripts/prepare-pg.ps1` e os dois READMEs. Teste a criação, a listagem e a restauração de um backup com o instalador em um ambiente sem PostgreSQL no PATH e sem SACI_PG_BIN.
