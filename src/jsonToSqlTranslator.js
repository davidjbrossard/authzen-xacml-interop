class JsonToSqlTranslator {
  /**
   * Translates a JSON object from a CAQ service (conformant with sample.caq.response.json)
   * into a SQL SELECT statement.
   *
   * @param {object} caqResponseJson The JSON object to translate.
   * @param {string} targetResource The database table to select from. Defaults to 'records'.
   * @param {string[]} fields An array of column names to select. Defaults to ['id'].
   * @returns {string} A SQL SELECT statement.
   */
  translate(caqResponseJson, targetResource = 'records', fields = ['id']) {
    console.log(caqResponseJson);
    if (
      !caqResponseJson ||
      !caqResponseJson.response ||
      !caqResponseJson.response.apply ||
      typeof caqResponseJson.response.apply !== 'object'
    ) {
      console.error(
        'Invalid CAQ response structure for SQL translation. Expected response.apply object.'
      );
      // Return a query that selects the default projection from the default table but likely yields no results
      const safeProjection =
        Array.isArray(fields) && fields.length > 0 ? fields : ['id'];
      const safeTable =
        typeof targetResource === 'string' && targetResource
          ? targetResource
          : 'records';
      return `SELECT ${safeProjection
        .map(this._sanitizeIdentifier)
        .join(', ')} FROM ${this._sanitizeIdentifier(
        safeTable
      )} WHERE 1=0; /* Error: Invalid CAQ Response Structure */`;
    }

    const rootApplyBlock = caqResponseJson.response.apply;
    const whereConditions = this._parseApplyBlock(rootApplyBlock);

    const selectClause = `SELECT ${fields
      .map(this._sanitizeIdentifier)
      .join(', ')}`;
    const fromClause = `FROM ${this._sanitizeIdentifier(targetResource)}`;

    let whereClause = '';
    if (
      whereConditions &&
      whereConditions !== '1=1' &&
      whereConditions !== '1=0'
    ) {
      whereClause = `WHERE ${whereConditions}`;
    } else if (whereConditions === '1=0') {
      whereClause = 'WHERE 1=0'; // Condition is always false
    }
    // If whereConditions is '1=1' (always true), no WHERE clause is needed.

    return `${selectClause} ${fromClause} ${whereClause};`
      .replace(/\\s+/g, ' ')
      .trim();
  }

  _parseApplyBlock(applyBlock) {
    if (!applyBlock || !applyBlock.function || !applyBlock.arguments) {
      console.warn('Skipping malformed apply block:', applyBlock);
      return '1=0'; // Fail closed for malformed blocks
    }

    const func = applyBlock.function.toLowerCase();
    const args = applyBlock.arguments;

    switch (func) {
      case 'or':
        const orConditions = args.map((arg) => this._parseApplyBlock(arg.apply));
        if (orConditions.some((c) => c === '1=1')) return '1=1'; // If any part is TRUE, the OR is TRUE
        const validOrConditions = orConditions.filter((c) => c && c !== '1=0');
        if (validOrConditions.length === 0) return '1=0'; // All parts were FALSE or invalid
        return `(${validOrConditions.join(' OR ')})`;

      case 'and':
        const andConditions = args.map((arg) => this._parseApplyBlock(arg.apply));
        if (andConditions.some((c) => c === '1=0')) return '1=0'; // If any part is FALSE, the AND is FALSE
        const validAndConditions = andConditions.filter((c) => c && c !== '1=1');
        if (validAndConditions.length === 0) return '1=1'; // All parts were TRUE or invalid
        return `(${validAndConditions.join(' AND ')})`;

      case 'anyof': // Wrapper for a single comparison based on the sample
        if (args.length !== 3) {
          console.warn('Invalid arguments for anyOf:', args);
          return '1=0';
        }
        const functionElement = args[0].functionElement;
        const constant = args[1].constant;
        const attributeDesignator = args[2].attributeDesignator;

        if (
          !functionElement ||
          !constant ||
          !attributeDesignator ||
          typeof functionElement.name !== 'string' ||
          constant.value === undefined || // value can be null, so check for undefined
          typeof attributeDesignator.attributeName !== 'string'
        ) {
          console.warn('Missing or malformed elements in anyOf arguments:', args);
          return '1=0';
        }

        const opName = functionElement.name.toLowerCase();
        const attrName = this._sanitizeIdentifier(attributeDesignator.attributeName);
        let value = constant.value;
        // const valueType = constant.type; // Available if needed for type-specific handling

        switch (opName) {
          case 'equal':
            return `${attrName} = ${this._sanitizeValue(value)}`;
          case 'notequal': // Assuming this might exist
            return `${attrName} != ${this._sanitizeValue(value)}`;
          case 'startswith':
            return `${attrName} LIKE ${this._sanitizeValue(value + '%')}`;
          case 'endswith': // Assuming this might exist
            return `${attrName} LIKE ${this._sanitizeValue('%' + value)}`;
          case 'contains': // Assuming this might exist
            return `${attrName} LIKE ${this._sanitizeValue('%' + value + '%')}`;
          // TODO: Add more operators: gt, lt, gte, lte, etc.
          // e.g., case 'greaterthan': return `${attrName} > ${this._sanitizeValue(value, 'number')}`;
          default:
            console.warn(`Unsupported function in anyOf: ${opName}`);
            return '1=0'; // Unknown function
        }
      default:
        console.warn(`Unsupported top-level function in apply block: ${func}`);
        return '1=0'; // Fail closed
    }
  }

  _sanitizeIdentifier(identifier) {
    if (typeof identifier !== 'string') return 'invalid_identifier';
    // Replace dots with underscores, then remove any remaining non-alphanumeric_ characters.
    return identifier.replace(/\\./g, '_').replace(/[^a-zA-Z0-9_]/g, '');
  }

  _sanitizeOperator(operator) {
    // This method is not directly used by the new _parseApplyBlock logic,
    // but kept in case it's useful for other extensions.
    const allowedOperators = [
      '=',
      '<',
      '>',
      '<=',
      '>=',
      '!=',
      '<>',
      'LIKE',
      'IN',
      'NOT IN',
    ];
    if (
      typeof operator === 'string' &&
      allowedOperators.includes(operator.toUpperCase())
    ) {
      return operator.toUpperCase();
    }
    console.warn(
      `Unsupported or invalid operator: ${operator}. Defaulting to '='.`
    );
    return '=';
  }

  _sanitizeValue(value, operator = '=') {
    // The 'operator' param is from the old structure, less relevant here
    // but kept for signature compatibility if this method is reused.
    // Type of value is now more directly handled.

    if (operator.toUpperCase() === 'IN' || operator.toUpperCase() === 'NOT IN') {
      // This part is for the old structure's "IN" operator.
      // The new "anyOf" structure doesn't directly map to SQL IN with a list of constants yet.
      if (Array.isArray(value)) {
        return `(${value.map((v) => this._sanitizeValue(v)).join(', ')})`;
      } else {
        console.warn(
          `Value for IN operator should be an array, received: ${value}`
        );
        return "('')";
      }
    }

    if (typeof value === 'string') {
      return `'${value.replace(/'/g, "''")}'`; // Escape single quotes
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value.toString();
    }
    if (typeof value === 'boolean') {
      return value ? 'TRUE' : 'FALSE';
    }
    if (value === null) {
      return 'NULL';
    }
    // For other types (undefined, object, etc.), treat as an error or unhandled case.
    // Returning NULL might be a default, but could lead to unexpected query behavior.
    console.warn(`Unsupported value type: ${typeof value}. Treating as SQL NULL.`);
    return 'NULL';
  }
}

module.exports = { JsonToSqlTranslator };
