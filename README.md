# Fila Sankhya

App local em Node.js e Express que executa os JSONs de `Fila Requisições/` na ordem escolhida e mostra as respostas em tempo real.

## Como rodar

Use Node.js 22 ou mais recente. No PowerShell, dentro deste projeto:

```powershell
npm.cmd install
Copy-Item .env.example .env
```

Preencha `SANKHYA_CLIENT_ID`, `SANKHYA_CLIENT_SECRET` e `SANKHYA_X_TOKEN` no `.env`. O endereço padrão é o Sandbox.

```powershell
npm.cmd start
```

Abra [http://127.0.0.1:3000](http://127.0.0.1:3000). Adicione os arquivos, use as setas para ajustar a ordem e clique em **Iniciar fila**. A execução acontece no servidor e continua se a aba for fechada. O último relatório fica em memória até a próxima execução ou até o servidor ser desligado. Use **Baixar relatório JSON** para guardá-lo.

## Como funciona

- O backend faz `POST /authenticate` com `client_credentials` e `X-Token`. Toda chamada da fila recebe `Authorization: Bearer <token>`. O token é reutilizado por até três minutos ou pelo prazo menor informado pela API, com renovação antes da próxima requisição. [Autenticação Sankhya](https://developer.sankhya.com.br/reference/post_authenticate)
- Cada arquivo é enviado como corpo do POST. Use o seletor na fila para definir o módulo da requisição (`mge`, `mgecom` ou `mgecontab`). O padrão é `mge`, com `mgecom` para `CACSP`. Para `LancamentoPartidasSP`, `SANKHYA_MODULO_CONTABIL` pode mudar o padrão, sem substituir a escolha feita na tela. O relatório registra o módulo de cada etapa. [Gateway Sankhya](https://developer.sankhya.com.br/reference/requisi%C3%A7%C3%B5es-via-gateway)
- O relatório traz status HTTP, duração e corpo da resposta. Mesmo se o HTTP for 2xx, um retorno do gateway sem `status: "1"` não é tratado como sucesso.
- Por padrão, a fila pausa em cada falha. Use **Pular requisição** na linha que falhou para seguir para o próximo item ou finalizar, se era o último. O erro e a resposta ficam no relatório. Em **Encerrar fila**, os itens restantes não são executados. Também é possível marcar **Pular automaticamente as requisições que falharem** antes de iniciar. Não há repetição automática ou reversão dos itens anteriores.
- Os JSONs são enviados com os valores já preenchidos. Se uma partida precisar do `NUMLOTE` gerado por um passo anterior, ajuste o arquivo antes de executar a fila dependente. O app não transfere valores de uma resposta para outra.

## Testes

```powershell
npm.cmd test
```

Os testes não enviam dados para a Sankhya.
