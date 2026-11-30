AgroMapa v0.10 — app instalável (PWA). Publicado no GitHub Pages. Os dados ficam no aparelho de quem usa; este repositório tem só o código.

## Executar e verificar

Requer Node.js 24. Não é necessário instalar dependências para a prévia ou os testes.

```sh
node tools/serve.cjs
node --test tests/*.test.cjs
```

Abra `http://127.0.0.1:4173`. A prévia usa dados próprios dessa origem; não altera os dados do site publicado. O mapa e as fontes ainda dependem das bibliotecas e serviços externos no primeiro acesso.

## Gravação e sincronização

- Registros, fila de envio e estado local são gravados na mesma transação IndexedDB. O controle de alterações avança somente após a confirmação da transação.
- Salvamentos são serializados. Uma falha mantém as alterações disponíveis para uma nova tentativa enquanto a página permanece aberta.
- Autenticação e API têm limite de espera de 20 segundos; arquivos, importações e laudos usam 60 segundos, incluindo leitura da resposta. A sincronização pode ser tentada novamente após uma falha de rede.
- A restauração prepara uma cópia do estado e valida listas, identificadores, coordenadas e referências de propriedade antes de aplicar o backup. Arquivos maiores que 20 MB ou com mais de 100 mil registros são recusados.
- `backup.js` concentra a preparação do backup, sem acesso ao DOM ou ao banco. Os testes dessa rotina e da persistência ficam em `tests/` e podem ser executados pelo comando acima. A configuração de GitHub Actions foi preparada localmente, mas não publicada: a conexão atual não possui permissão para criar workflows.

## Interface

O mapa no celular mantém a navegação visível, oferece um painel recolhível e agrupa as camadas em um menu. Formulários usam uma coluna em telas estreitas, controles maiores e fonte de 16 px. Alertas e tarefas precedem o perfil da propriedade. Gráficos oferecem uma tabela de valores e o menu Mais permite navegação por teclado e fechamento com Escape.

## Publicação e limites da validação

Publique `index.html`, `backup.js`, `storage.js`, `account-store.js`, `account-migration.js`, `sw.js` e os demais recursos juntos. Ao alterar os arquivos da aplicação, atualize o nome de cache em `sw.js` para oferecer a nova versão aos aplicativos instalados. O banco não é apagado por essa atualização.

Os testes de falhas usam uma simulação de IndexedDB; a verificação manual no Chrome cobre a gravação real com a biblioteca `idb` e a leitura após recarregar. O núcleo da API, a migração SQL e as políticas de acesso estão em `supabase/`. Ainda exigem implantação e validação em um projeto real antes de ativar a sincronização entre contas/aparelhos.

## Dados separados por conta

Cada conta usa um banco próprio, identificado pelo ID do usuário. O modo sem login também tem seu banco. Sair salva as alterações antes de trocar de espaço; uma falha impede a troca. A fila de envio, exclusões pendentes, versões, conflitos e fotos continuam na origem. Outras abas detectam a troca; operações antigas continuam vinculadas ao banco original.

O banco antigo agromapa permanece intacto. A migração copia propriedades locais sem vínculo com contas para o modo local. Propriedades de contas são recuperadas somente com vínculo conhecido ou autorização retornada pelo servidor. Dados sem atribuição segura permanecem no original. Cada propriedade é atribuída uma única vez e copiada atomicamente com sua fila; repetir a migração não repõe envios concluídos. Colisões interrompem a cópia sem sobrescrever registros. O formato antigo state2 também é preservado.

Em Ajustes, uma conta pode copiar explicitamente propriedades do modo local. A origem permanece intacta. Limpar os dados afeta somente o espaço aberto. A separação é lógica, não criptografia nem substituto das políticas de acesso do servidor.

Para verificar o IndexedDB real, abra /tests/browser-accounts.html na prévia e execute os testes. Usam bancos temporários e contas fictícias, cobrindo alternância, fila, fotos e migração nos adaptadores nativo e idb. O login real e a sincronização com o servidor não foram validados: a configuração e o serviço de autenticação não estão neste repositório.

## Configurar o servidor

Consulte [o procedimento de implantação e testes](supabase/DEPLOY.md). O servidor inclui autenticação de cada solicitação, propriedades, registros com versões, conflitos e fotos privadas. O script `tools/configure-cloud.mjs` gera apenas a configuração pública. O teste `tools/verify-cloud-sync.mjs` exige duas contas de teste e abre quatro sessões independentes; sem as credenciais locais, encerra sem executar nem alegar validação remota. Arquivos `.env` não são versionados.

## Recuperação e permissões (v0.9)

Envios recusados são arquivados atomicamente em Alterações preservadas, com download em JSON e reenvio explícito. O recebimento remoto não apaga essa cópia. A resolução também é atômica e recusa sobrescrever uma edição mais recente. Ao mudar o papel, o cliente busca o histórico novamente antes de confirmar o novo cursor. Revogação mantém as cópias locais e a fila, informa o problema e não interrompe outras propriedades. A aba Financeiro é bloqueada conforme a permissão conhecida; isso não remove dados offline já baixados.

Controles de exclusão de tarefas têm área mínima de 44 × 44 px e nomes acessíveis. Recursos externos só são habilitados por config.features (reports, imports, licensedMaps), após disponibilização do respectivo servidor.

Validação completa local: node --test tests/*.test.cjs tests/*.test.mjs. Testes remotos com duas contas continuam dependentes da implantação Supabase; não foram executados nesta revisão.

## Correções de campo (29/11/2026)

- Backup: o arquivo leva os registros e as fotos guardadas no aparelho (formato `agromapa-backup` v2), com propriedade e data no nome; a restauração grava as fotos e aceita arquivos antigos (sem fotos). Limite de 200 MB. O Painel lembra do backup quando a propriedade está só no aparelho e o último tem 7 dias ou mais.
- Demarcação: a trava de tela acesa é pedida de novo quando o app volta do segundo plano.
- Ano agrícola: com operações ou lançamentos, o início automático (outubro com café, julho sem) é fixado na propriedade em vez de mudar ao criar ou excluir um talhão de café.
- Exclusão de talhão: "Desfazer" por 8 s; nesse intervalo a exclusão não é gravada nem enviada.
- Operações: aviso de estoque insuficiente antes de deixar o saldo negativo ("Salvar mesmo assim" confirma).
- Primeiro uso: remover o exemplo renomeia a propriedade para "Minha propriedade"; apagar os dados do espaço não repõe o exemplo.
- Sanidade: "Vacina aftosa" saiu da lista (vacinação encerrada no Brasil em 2024). Campos numéricos abrem teclado numérico.

Verificado nos testes do repositório e em navegador sem interface com tela de celular; não verificado em aparelho físico nem com servidor real.

## Compartilhamento e administradores

Uma propriedade enviada à nuvem pode ser compartilhada por convite (link de uso único, 7 dias). Papéis: **dono** (quem cadastrou; não pode ser alterado nem removido), **administrador** (todos os dados e as permissões dos membros: convidar em qualquer papel, mudar o papel, remover), **gerente** (todos os dados, inclusive financeiro; convida técnico e leitor), **técnico** (dados de campo, sem financeiro) e **leitor** (só consulta). As regras valem no servidor (`supabase/migrations`), não só na tela; convite criado por quem perdeu o papel deixa de valer. Depende do servidor implantado conforme `supabase/DEPLOY.md`. O papel de administrador está na migração inicial: se ela já tiver sido aplicada num projeto antes desta alteração, é preciso reaplicar num projeto novo ou escrever uma migração de ajuste.

## Recuperação completa (v0.10)

Em Ajustes → Exportar e importar, o backup completo inclui registros, fotos locais (miniatura e original quando existente), fila de envio, exclusões pendentes, conflitos e versões. Fotos já na nuvem e ausentes no aparelho precisam ser baixadas antes da exportação; sem acesso, o aplicativo informa a falha e não gera um backup incompleto. Não inclui senhas, sessões, mapas offline ou outros espaços de conta. Limite do arquivo: 200 MB.

Restaure backups de conta estando na mesma conta e projeto; backups locais ficam no espaço local. A restauração acrescenta propriedades ausentes ou aceita cópias idênticas. Dados diferentes, versões ou pendências mais recentes cancelam a operação inteira: não sobrescreva seu trabalho para tentar importar uma cópia antiga. Preferências existentes têm prioridade; clima e logos ausentes são recuperados. Arquivos JSON antigos continuam aceitos pelo importador de registros.

Permissões financeiras também restringem o painel, exportação de custos e backup completo de propriedades sem acesso financeiro. Cópias offline já baixadas não são apagadas. Rascunhos de operações e lançamentos impedem trocar ou criar propriedade até salvar/cancelar.

A chuva do painel é filtrada pelo ponto de medição escolhido. Os alertas meteorológicos de outros talhões são preservados; consultas falhas mantêm os últimos dados válidos e terminam em até 15 segundos por consulta.

Validação: execute node --test tests/*.test.cjs tests/*.test.mjs. O teste tests/browser-backup.html verifica fotos, fila e restauração repetida com IndexedDB real; abra em uma origem local nova, sem o service worker do aplicativo. Isso não substitui teste de login/sincronização com Supabase real.
