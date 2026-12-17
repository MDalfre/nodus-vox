# NodusVox

Chat de voz e compartilhamento de tela 100% P2P para grupos pequenos de amigos (até 10 pessoas).
Por enquanto: **chat de texto P2P** na rede local ou por endereço direto.

## Como rodar

Precisa do [Rust](https://rustup.rs) (e, no Windows, das ferramentas de C++ do Visual Studio).

```powershell
cargo run -- amigos
```

Os peers na mesma rede local se encontram sozinhos (mDNS). Para conectar por endereço direto:

```powershell
cargo run -- amigos /ip4/192.168.0.10/udp/4001/quic-v1
```

Para rodar duas instâncias no mesmo PC, use outra porta na segunda:

```powershell
$env:PORTA="4002"; cargo run -- amigos
```

Digite uma linha e aperte Enter para enviar. `Ctrl+C` sai.

O Firewall do Windows pode pedir permissão na primeira execução: libere em redes privadas.
