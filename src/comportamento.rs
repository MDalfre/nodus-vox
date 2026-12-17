//! A struct com os protocolos fica sozinha neste módulo só por causa do `allow` abaixo.

// A macro `NetworkBehaviour` gera uma chamada que nunca executa para o mDNS (o handler dele tem
// evento `Infallible`, o "Nothing" do Kotlin). O aviso é do código gerado, não do nosso.
#![allow(unreachable_code)]

use libp2p::{gossipsub, identify, mdns, ping, swarm::NetworkBehaviour};

/// Os protocolos que o nosso nó fala. A macro gera também o enum `ComportamentoEvent`, com uma
/// variante para cada campo.
#[derive(NetworkBehaviour)]
pub struct Comportamento {
    pub gossipsub: gossipsub::Behaviour,
    pub mdns: mdns::tokio::Behaviour,
    pub identify: identify::Behaviour,
    pub ping: ping::Behaviour,
}
