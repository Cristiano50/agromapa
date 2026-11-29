# Ativar login e sincronização

O código pode ser revisado e testado sem credenciais. Implantação e teste real exigem um projeto Supabase identificado e acesso administrativo autorizado. Não publique configuração de exemplo como se fosse um servidor ativo.

1. Use um projeto dedicado ao AgroMapa. Aplique `migrations/202611080001_agromapa.sql` como migração; não substitua tabelas ou políticas de um serviço existente sem revisão.
2. Configure `AGROMAPA_APP_URL=https://cristiano50.github.io/agromapa/` no ambiente da função. Opcionalmente, `AGROMAPA_ALLOWED_ORIGINS` recebe origens adicionais separadas por vírgula (somente as prévias autorizadas). Publique a Edge Function `agromapa-api` usando a configuração em `config.toml`. Ela verifica a sessão no Auth e encaminha o JWT do usuário para o banco. `SUPABASE_URL` e `SUPABASE_ANON_KEY` são disponibilizadas pelo ambiente Supabase; não requer chave administrativa no cliente.
3. Configure a URL do site para `https://cristiano50.github.io/agromapa/`. Habilite Email no Auth e configure os modelos de confirmação e Magic Link com o código `{{ .Token }}`, pois a interface recebe um código, não um link.
4. Configure um provedor SMTP para envio a usuários reais. O serviço padrão do Supabase tem restrições de destinatários e não atende a um lançamento público. Credenciais SMTP devem ficar somente no painel do serviço.
5. Gere `config.js` com `node tools/configure-cloud.mjs https://PROJETO.supabase.co CHAVE_PUBLICA`. Use apenas publishable/anon. Nunca coloque chave `service_role`, `sb_secret` ou senha no site.
6. Execute as verificações abaixo. Só então publique `config.js`, o cliente e uma nova versão do cache de `sw.js` juntos no GitHub Pages.

Referências: [login por código](https://supabase.com/docs/guides/auth/auth-email-passwordless), [SMTP](https://supabase.com/docs/guides/auth/auth-smtp), [autenticação de Edge Functions](https://supabase.com/docs/guides/functions/auth).

## Duas contas e quatro sessões

Antes do serviço real, execute os testes locais com `node --test tests/*.test.cjs tests/*.test.mjs`. Os testes SQL exigem `@electric-sql/pglite@0.5.15` instalado localmente (`npm install --no-save @electric-sql/pglite@0.5.15`) ou o caminho do módulo em `PGLITE_MODULE`. Sem essa dependência, os testes SQL são marcados como ignorados. O PostgreSQL/WASM valida SQL e políticas, mas usa substitutos mínimos dos schemas Auth/Storage e não testa rede ou concorrência entre conexões.

Crie duas contas exclusivas para teste, com e-mails distintos e confirmados. Defina em um arquivo `.env.cloud-test` local (ignorado pelo Git):

```dotenv
SUPABASE_URL=https://PROJETO.supabase.co
SUPABASE_ANON_KEY=CHAVE_PUBLICA
AGRO_API_URL=https://PROJETO.supabase.co/functions/v1/agromapa-api
AGRO_TEST_A_EMAIL=EMAIL_DE_TESTE_A
AGRO_TEST_A_PASSWORD=SENHA_DE_TESTE_A
AGRO_TEST_B_EMAIL=EMAIL_DE_TESTE_B
AGRO_TEST_B_PASSWORD=SENHA_DE_TESTE_B
```

Execute `node --env-file=.env.cloud-test tools/verify-cloud-sync.mjs`. O teste abre duas sessões por conta, cria propriedades identificadas como teste, verifica leitura/escrita cruzada bloqueada (incluindo REST direto), envio repetido, sincronização bidirecional, conflito de edição antiga, exclusão e cursor. As propriedades ficam preservadas para inspeção. Senhas e tokens não são impressos. As sessões de teste são encerradas ao terminar. A autenticação por senha desse teste não comprova entrega de e-mail OTP.

## Verificação da interface

Em perfis independentes de navegador, entre com A em uma janela de computador e outra de tamanho celular. Solicite e use códigos separados. Crie uma propriedade, envie para a nuvem, altere uma tarefa, sincronize e confirme em ambas. Repita com B. A lista de B não deve mostrar a propriedade de A. Teste sair/entrar, recarregar, editar sem rede e reconectar. Uma edição conflitante deve aparecer para resolução, sem desaparecer da fila silenciosamente.

Repita em um computador e um celular físicos para validar os aparelhos reais. Uma janela estreita e quatro sessões da API não equivalem a esse teste. Não considere o serviço ativo até validar o projeto publicado e a entrega dos códigos.

## Escopo

O núcleo atende login, propriedades, registros, conflitos, fotos privadas e membros. Mapas licenciados, laudos PDF e importações do serviço anterior dependem de implementações externas e não devem ser apresentados como configurados por esta implantação.

As políticas bloqueiam futuros acessos após revogação, mas não removem cópias offline já baixadas. O cliente v0.9 reinicia a leitura quando detecta mudança de papel para recuperar o histórico previamente oculto. A aba Financeiro respeita a permissão conhecida, sem prometer remoção de cópias offline.
