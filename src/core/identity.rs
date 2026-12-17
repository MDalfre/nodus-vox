//! Persisting the node identity (its key pair).

use std::{fs, io::ErrorKind, path::Path};

use anyhow::{Context, Result};
use libp2p::identity::Keypair;

/// Reads the key pair from `path`, or creates one and saves it there on the first run.
pub fn load_or_create(path: &Path) -> Result<Keypair> {
    match fs::read(path) {
        Ok(bytes) => Keypair::from_protobuf_encoding(&bytes)
            .with_context(|| format!("invalid key file: {}", path.display())),
        Err(error) if error.kind() == ErrorKind::NotFound => {
            let keypair = Keypair::generate_ed25519();
            fs::write(path, keypair.to_protobuf_encoding()?)
                .with_context(|| format!("could not write {}", path.display()))?;
            Ok(keypair)
        }
        // Any other error (permissions, etc.) must not silently replace the identity.
        Err(error) => Err(error).with_context(|| format!("could not read {}", path.display())),
    }
}
