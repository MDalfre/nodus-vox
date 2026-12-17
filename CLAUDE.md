# NodusVox (apelido: NodusV)

App desktop de chat de voz e compartilhamento de tela **100% P2P**, para grupos pequenos de amigos
(até 10 pessoas). "Nodus" (nó) + "Vox" (voz), em latim.

- Crate: `nodus-vox`. Binário: `nodusvox`. Edition 2024.
- O `AGENTS.md` da pasta pai (`C:\Users\marci\Github`) é de outro projeto (csdle) e não vale aqui.

## Como o dev quer aprender

O dev é Kotlin/Java e está aprendendo Rust com este projeto. Sempre:

- Explicar o código fazendo paralelos com Kotlin/Java quando ajudar.
- Avançar em passos pequenos que dê para entender e testar. Depois de cada passo, dizer como testar.
- Rodar `cargo build` e `cargo clippy` a cada passo e corrigir os avisos.
- Fazer um commit no git a cada marco concluído, com mensagem descritiva.
- Responder em português.

## Decisões de arquitetura

### Rede e conexão

- rust-libp2p para rede, descoberta e NAT traversal. Identidade por par de chaves, sem contas.
- Preferir QUIC (UDP), que tem mais sucesso em hole punching.
- Hole punching via AutoNAT + identify + relay (circuit relay v2) + DCUtR. Sem servidor TURN próprio.
- O mesmo binário roda como cliente ou como servidor (`--modo-servidor`). O modo servidor faz
  relay de coordenação + rendezvous + identify.
- Vai existir um "servidor dumb" na nuvem (uma instância do próprio binário em modo servidor, com
  endereço fixo) só para bootstrap, rendezvous e coordenação do hole punching. Ele **NUNCA** repassa
  voz nem vídeo e não guarda nada.
- O app não pode depender do servidor dumb: os clientes guardam os últimos peers vistos e tentam
  reconectar direto neles; o link de convite pode levar endereços de amigos como pontos de entrada
  extras; amigos com porta aberta/IPv6 também podem rodar o modo servidor.
- Quando o hole punching falhar entre dois amigos, a mídia passa por um terceiro amigo alcançável
  (relay de mídia entre peers), não pelo servidor.

### Salas

- Uma sala é uma chave secreta aleatória de 32 bytes. O hash dela é o tópico de encontro (no
  rendezvous ou na DHT Kademlia), e a chave também pode criptografar o conteúdo da sala.
- Link de convite = a chave codificada (ex.: `nodusvox://sala/<chave>`). Manda-se uma vez para cada
  amigo; o app guarda as salas numa lista local e entra nelas automaticamente ao abrir, como a lista
  de servidores do Discord. Ninguém "hospeda" a sala.
- Estado da sala (nome, membros, apelidos, histórico de texto): cada membro guarda uma cópia local e
  sincroniza com quem estiver online. Começar com "última edição vence" por timestamp; CRDT se
  precisar no futuro.
- Remover alguém = gerar uma chave nova e redistribuir para os membros que ficam.

### Voz

- Mesh completa (todo mundo manda para todo mundo). Opus a ~32-48 kbps por stream.
- Libs previstas: cpal (captura/reprodução) + opus, com jitter buffer.

### Compartilhamento de tela

- Codificar **UMA** vez (encoder de hardware, de preferência NVENC; o dev tem uma RTX 5070) e
  repassar os mesmos pacotes. É como um SFU, mas distribuído entre os amigos.
- Distribuição em árvore: quem compartilha manda para 2-3 amigos com bom upload, e eles repassam para
  o resto. Os repetidores são escolhidos por medição de upload/latência.
- Simulcast (ex.: 720p + 360p): cada repetidor escolhe a camada por amigo. Qualidade padrão 720p30.
  Um pouco de delay é aceitável.
- Agregar pedidos de keyframe (PLI/FIR) nos repetidores, ter um "pai reserva" para reconexão rápida
  quando um repetidor cai, e mandar o áudio da tela pela mesma árvore com timestamps RTP para manter
  a sincronia.
- Para mídia, avaliar o str0m (WebRTC sans-IO, controle de cada pacote RTP) versus RTP/Opus direto
  sobre streams QUIC do libp2p.

### Interface

- Tauri (backend Rust + frontend web), no fim do roadmap.

## Roadmap

- [x] 1. Chat de texto P2P (LAN + endereço direto)
- [ ] 2. Modo servidor (relay + rendezvous + identify) + hole punching (AutoNAT + DCUtR), para
      conectar pela internet sem abrir porta no roteador ← **próximo**
- [ ] 3. Salas via link de convite (chave secreta → tópico), lista de salas salva localmente, cache de
      peers conhecidos e DHT Kademlia como plano B
- [ ] 4. Voz entre 2 pessoas (cpal + opus + jitter buffer)
- [ ] 5. Voz em mesh com o grupo todo
- [ ] 6. Compartilhamento de tela: captura + encode único (NVENC) + árvore de repasse + simulcast
- [ ] 7. Interface com Tauri

## Estado do código

- `src/main.rs`: argumentos, loop `tokio::select!` (teclado + eventos do swarm).
- `src/comportamento.rs`: struct `Comportamento` (gossipsub, mdns, identify, ping).
- `src/rede.rs`: configuração dos protocolos e montagem do swarm.
- O conteúdo publicado no gossipsub é `8 bytes de timestamp em nanossegundos + texto UTF-8`. O id da
  mensagem é o hash desse conteúdo; o timestamp impede que dois "oi" iguais sejam descartados como
  duplicata. Todos os peers precisam usar o mesmo formato.
- Identidade nova a cada execução (persistir a chave quando as salas forem implementadas).

## Comandos

```powershell
cargo build
```

```powershell
cargo clippy --all-targets -- -D warnings
```

```powershell
cargo run -- <sala> [multiaddr-do-amigo]
```

A porta padrão é 4001; mude com a variável de ambiente `PORTA`.
