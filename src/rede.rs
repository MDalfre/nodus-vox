//! Tudo que é "montar a rede": quais protocolos o nó fala e como o swarm é criado.

use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    time::Duration,
};

use anyhow::Result;
use libp2p::{
    Swarm, SwarmBuilder, gossipsub, identify, identity::Keypair, mdns, noise, ping, tcp, yamux,
};

use crate::comportamento::Comportamento;

const PROTOCOLO: &str = "/nodusvox/0.1.0";

/// Cria o nó libp2p com uma identidade nova, falando TCP e QUIC.
pub fn criar_swarm() -> Result<Swarm<Comportamento>> {
    let swarm = SwarmBuilder::with_new_identity()
        .with_tokio()
        // TCP precisa de criptografia (noise) e multiplexação (yamux) por cima.
        .with_tcp(
            tcp::Config::default(),
            noise::Config::new,
            yamux::Config::default,
        )?
        // QUIC já vem criptografado e multiplexado.
        .with_quic()
        .with_behaviour(criar_comportamento)?
        // Mantém a conexão aberta mesmo que ninguém esteja falando por um tempo.
        .with_swarm_config(|c| c.with_idle_connection_timeout(Duration::from_secs(60)))
        .build();

    Ok(swarm)
}

fn criar_comportamento(
    chave: &Keypair,
) -> Result<Comportamento, Box<dyn std::error::Error + Send + Sync>> {
    let config_gossipsub = gossipsub::ConfigBuilder::default()
        // Só aceita mensagens assinadas e com assinatura válida.
        .validation_mode(gossipsub::ValidationMode::Strict)
        .message_id_fn(id_da_mensagem)
        .build()?;

    let gossipsub = gossipsub::Behaviour::new(
        gossipsub::MessageAuthenticity::Signed(chave.clone()),
        config_gossipsub,
    )?;

    let peer_id = chave.public().to_peer_id();
    let mdns = mdns::tokio::Behaviour::new(mdns::Config::default(), peer_id)?;

    let identify =
        identify::Behaviour::new(identify::Config::new(PROTOCOLO.to_string(), chave.public()));

    Ok(Comportamento {
        gossipsub,
        mdns,
        identify,
        ping: ping::Behaviour::default(),
    })
}

/// O id de uma mensagem é o hash do conteúdo: conteúdo repetido = mensagem repetida.
fn id_da_mensagem(mensagem: &gossipsub::Message) -> gossipsub::MessageId {
    let mut hasher = DefaultHasher::new();
    mensagem.data.hash(&mut hasher);
    gossipsub::MessageId::from(hasher.finish().to_string())
}
