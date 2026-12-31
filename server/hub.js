const userClients = new Map(); // userId -> Set<res>
const adminClients = new Set();

export function addUserClient(userId, res) {
  if (!userClients.has(userId)) userClients.set(userId, new Set());
  userClients.get(userId).add(res);
  return () => {
    const set = userClients.get(userId);
    if (!set) return;
    set.delete(res);
    if (!set.size) userClients.delete(userId);
  };
}

export function addAdminClient(res) {
  adminClients.add(res);
  return () => adminClients.delete(res);
}

export function isOnline(userId) {
  const set = userClients.get(userId);
  return Boolean(set && set.size);
}

export function userClientEntries() {
  return userClients.entries();
}

export function adminClientsList() {
  return adminClients;
}

export function safeWrite(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    try {
      res.end();
    } catch {
      /* ignore */
    }
  }
}

export function closeAllClients() {
  for (const set of userClients.values()) {
    for (const res of set) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
  }
  userClients.clear();
  for (const res of adminClients) {
    try {
      res.end();
    } catch {
      /* ignore */
    }
  }
  adminClients.clear();
}
