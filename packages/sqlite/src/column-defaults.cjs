'use strict';

const { integer } = require('drizzle-orm/sqlite-core');

// Common representation of the schema's INTEGER NOT NULL DEFAULT 0 columns.
function zeroDefaultInteger(name) {
  return integer(name).notNull().default(0);
}

module.exports = { zeroDefaultInteger };
