//! What agents reach of the running program (1.0, spec "ИИ-агенты"). Stage 4 adds the connector's port and
//! token here; until then the lock carries no address.

use herplan_storage::LockIpc;

/// The connector's address written into `.herplan/lock`, when it listens.
pub fn lock_ipc() -> Option<LockIpc> {
    None
}
