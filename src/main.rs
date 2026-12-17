//! NodusVox, marco 1: chat de texto P2P.

mod comportamento;
mod rede;

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use libp2p::{
    Multiaddr, PeerId, Swarm, futures::StreamExt, gossipsub, mdns, ping, swarm::SwarmEvent,
};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::comportamento::{Comportamento, ComportamentoEvent};

const PORTA_PADRAO: u16 = 4001;
const PING_LENTO: Duration = Duration::from_millis(150);
/// Quantos bytes de timestamp vão na frente do texto de cada mensagem.
const TAMANHO_CARIMBO: usize = 8;

#[tokio::main]
async fn main() -> Result<()> {
    // skip(1): o primeiro argumento é o caminho do próprio executável.
    let mut argumentos = std::env::args().skip(1);
    let Some(sala) = argumentos.next() else {
        bail!("uso: nodusvox <sala> [multiaddr-do-amigo]");
    };
    let amigo: Option<Multiaddr> = argumentos
        .next()
        .map(|texto| texto.parse())
        .transpose()
        .context("o endereço do amigo não é um multiaddr válido")?;
    let porta = ler_porta()?;

    let mut swarm = rede::criar_swarm()?;
    println!("Meu PeerId: {}", swarm.local_peer_id());

    let topico = gossipsub::IdentTopic::new(format!("nodusvox/sala/{sala}"));
    swarm.behaviour_mut().gossipsub.subscribe(&topico)?;

    swarm.listen_on(format!("/ip4/0.0.0.0/udp/{porta}/quic-v1").parse()?)?;
    swarm.listen_on(format!("/ip4/0.0.0.0/tcp/{porta}").parse()?)?;

    if let Some(endereco) = amigo {
        println!("Conectando em {endereco}...");
        swarm.dial(endereco)?;
    }

    println!("Sala \"{sala}\". Digite e aperte Enter (Ctrl+C sai).");
    let mut teclado = BufReader::new(tokio::io::stdin()).lines();

    loop {
        // Espera o que acontecer primeiro: uma linha digitada ou um evento da rede.
        tokio::select! {
            linha = teclado.next_line() => {
                match linha? {
                    Some(texto) => publicar(&mut swarm, &topico, texto.trim()),
                    None => break, // a entrada foi fechada
                }
            }
            evento = swarm.select_next_some() => tratar_evento(&mut swarm, evento),
        }
    }

    Ok(())
}

fn ler_porta() -> Result<u16> {
    match std::env::var("PORTA") {
        Ok(valor) => valor
            .parse()
            .with_context(|| format!("PORTA inválida: {valor}")),
        Err(_) => Ok(PORTA_PADRAO),
    }
}

fn publicar(swarm: &mut Swarm<Comportamento>, topico: &gossipsub::IdentTopic, texto: &str) {
    if texto.is_empty() {
        return;
    }
    let resultado = swarm
        .behaviour_mut()
        .gossipsub
        .publish(topico.clone(), codificar(texto));

    match resultado {
        Ok(_) => {}
        Err(gossipsub::PublishError::NoPeersSubscribedToTopic) => {
            println!("(ninguém na sala ainda, mensagem não enviada)");
        }
        Err(erro) => println!("Falha ao enviar: {erro}"),
    }
}

/// Conteúdo da mensagem = carimbo de tempo + texto. Sem o carimbo, dois "oi" iguais teriam o
/// mesmo id (hash do conteúdo) e o segundo seria descartado como duplicata.
fn codificar(texto: &str) -> Vec<u8> {
    let carimbo = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duracao| duracao.as_nanos() as u64);

    let mut dados = carimbo.to_be_bytes().to_vec();
    dados.extend_from_slice(texto.as_bytes());
    dados
}

/// Caminho inverso do `codificar`. `None` se a mensagem for curta demais.
fn decodificar(dados: &[u8]) -> Option<String> {
    let texto = dados.get(TAMANHO_CARIMBO..)?;
    Some(String::from_utf8_lossy(texto).into_owned())
}

/// Os últimos 6 caracteres do PeerId, para identificar quem é quem na tela.
fn apelido(peer: &PeerId) -> String {
    let id = peer.to_base58();
    id[id.len().saturating_sub(6)..].to_string()
}

fn tratar_evento(swarm: &mut Swarm<Comportamento>, evento: SwarmEvent<ComportamentoEvent>) {
    match evento {
        SwarmEvent::NewListenAddr { address, .. } => {
            println!("Escutando em {address}/p2p/{}", swarm.local_peer_id());
        }
        SwarmEvent::ListenerClosed {
            reason: Err(erro), ..
        } => {
            println!("Parei de escutar (a porta está em uso?): {erro}");
        }
        SwarmEvent::ConnectionEstablished {
            peer_id, endpoint, ..
        } => {
            println!(
                "Conexão aberta com {} via {}",
                apelido(&peer_id),
                endpoint.get_remote_address()
            );
        }
        SwarmEvent::ConnectionClosed {
            peer_id,
            num_established,
            ..
        } => {
            println!(
                "Conexão fechada com {} (restam {num_established})",
                apelido(&peer_id)
            );
        }
        SwarmEvent::OutgoingConnectionError { peer_id, error, .. } => {
            let quem = peer_id.map_or_else(|| "?".to_string(), |p| apelido(&p));
            println!("Falha ao conectar em {quem}: {error}");
        }
        SwarmEvent::IncomingConnectionError { error, .. } => {
            println!("Falha numa conexão recebida: {error}");
        }
        SwarmEvent::Behaviour(ComportamentoEvent::Mdns(mdns::Event::Discovered(peers))) => {
            for (peer, endereco) in peers {
                println!("mDNS: achei {} em {endereco}", apelido(&peer));
                swarm.behaviour_mut().gossipsub.add_explicit_peer(&peer);
            }
        }
        SwarmEvent::Behaviour(ComportamentoEvent::Mdns(mdns::Event::Expired(peers))) => {
            for (peer, _) in peers {
                swarm.behaviour_mut().gossipsub.remove_explicit_peer(&peer);
            }
        }
        SwarmEvent::Behaviour(ComportamentoEvent::Gossipsub(gossipsub::Event::Subscribed {
            peer_id,
            topic,
        })) => {
            println!("{} está no tópico {topic}", apelido(&peer_id));
        }
        SwarmEvent::Behaviour(ComportamentoEvent::Gossipsub(gossipsub::Event::Message {
            message,
            ..
        })) => {
            // `source` é quem assinou a mensagem, mesmo que ela tenha passado por outro peer.
            if let (Some(autor), Some(texto)) = (message.source, decodificar(&message.data)) {
                println!("[{}] {texto}", apelido(&autor));
            }
        }
        SwarmEvent::Behaviour(ComportamentoEvent::Ping(ping::Event {
            peer,
            result: Ok(rtt),
            ..
        })) if rtt > PING_LENTO => {
            println!("Ping alto com {}: {} ms", apelido(&peer), rtt.as_millis());
        }
        // Os demais eventos não interessam por enquanto.
        _ => {}
    }
}
