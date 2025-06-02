const express = require('express');
const {readFileSync} = require('fs');
const handlebars = require('handlebars');
const {
  buildXACMLRequest,
  buildVerboseXACMLRequest,
} = require('./buildXACMLRequest');
const {translateXACMLResponse} = require('./translateXACMLResponse');
const {SecretManagerServiceClient} = require('@google-cloud/secret-manager');
const axios = require('axios');
// const {
//   JsonToSqlTranslator: SimplifiedConstraintsTranslator,
// } = require('./jsonToSqlTranslator');
const sqlite3 = require('sqlite3').verbose(); // Import sqlite3
const attributeMappings = require('../config/attributeMapping.json'); // Added: Load attribute mappings
const caqToSqlMappings = require('../config/caqToSqlMapping.json'); // Added: Load CAQ to SQL mappings
const dbFilePath = 'data/dev.db'; // Define the path to the SQLite database file


// const {url} = require('inspector');

let PASSWORD = 'password'; // Default password for testing purposes
let CAQ_PASSWORD = 'password'; // Default CAQ password for testing purposes
const URLS = {
  axiomatics: {
    url: 'https://ads-authzen-interop-vji43cydea-uc.a.run.app/application/authorize',
    username: 'authz-user',
    caq: {
      url: 'https://caq-549681914412.us-central1.run.app/authorization/simplified-constraints',
      // url: 'http://localhost:8580/authorization/simplified-constraints',
      username: 'pep-user',
    },
  },
  thales: {
    url: 'https://restful-pdp-vji43cydea-uc.a.run.app/services/pdp',
  },
};

const client = new SecretManagerServiceClient();
async function accessSecret() {
  const [version] = await client.accessSecretVersion({
    name: 'projects/549681914412/secrets/PDP_PASSWORD/versions/2',
  });
  const [caqversion] = await client.accessSecretVersion({
    name: 'projects/549681914412/secrets/CAQ_PASSWORD/versions/1',
  });
  const payload = version.payload.data.toString('utf8');
  PASSWORD = payload;
  CAQ_PASSWORD = caqversion.payload.data.toString('utf8');
}

const app = express();
app.use(express.json());
app.use('/assets', express.static('www/assets'));
app.use('/images', express.static('www/images'));

// The HTML content is produced by rendering a handlebars template.
// The template values are stored in global state for reuse.
const data = {
  service: process.env.K_SERVICE || '???',
  revision: process.env.K_REVISION || '???',
};
let template;

app.get('/', async (req, res) => {
  // The handlebars template is stored in global state so this will only once.
  if (!template) {
    // Load Handlebars template from filesystem and compile for use.
    try {
      template = handlebars.compile(readFileSync('www/index.html', 'utf8'));
    } catch (e) {
      console.error(e);
      res.status(500).send('Internal Server Error');
    }
  }

  // Apply the template to the parameters to generate an HTML string.
  try {
    const output = template(data);
    res.status(200).send(output);
  } catch (e) {
    console.error(e);
    res.status(500).send('Internal Server Error');
  }
});

app.post('/access/v1/evaluation', evaluationHandler);
app.post('/access/v1/evaluations', evaluationsHandler);
app.post('/access/v1/search/subject', searchHandler);
app.post('/access/v1/search/action', searchHandler);
app.post('/access/v1/search/resource', searchHandler);

app.get('/.well-known/authzen-configuration', metadataHandler);

async function metadataHandler(req, res) {
  console.log('Entering AuthZEN XACML Proxy - Metadata Request');
  // 1. Prepare the metadata response
  const hostname = req.headers.host; // Retrieve hostname from request headers
  const protocol = 'https'; // Retrieve protocol (http or https)
  const baseUrl = `${protocol}://${hostname}`;

  const metadata = {
    policy_decision_point: baseUrl, // Use dynamic base URL
    access_evaluation_endpoint: `${baseUrl}/access/v1/evaluation`, // Use dynamic base URL
    access_evaluations_endpoint: `${baseUrl}/access/v1/evaluations`, // Use dynamic base URL
    search_subject_endpoint: `${baseUrl}/access/v1/search/subject`, // Use dynamic base URL
    search_resource_endpoint: `${baseUrl}/access/v1/search/resource`, // Use dynamic base URL
    search_action_endpoint: `${baseUrl}/access/v1/search/action`, // Use dynamic base URL
  };
  // 2. Send the metadata response
  res.status(200).contentType('application/json').send(metadata);
}

async function evaluationHandler(req, res) {
  await accessSecret();
  console.log('Entering AuthZEN XACML Proxy - Single Request');
  // 1. Prepare request to XACML Authorization Service (PDP)
  axios
    .post(
      URLS.axiomatics.url,
      // 1.a Translate the incoming request from AuthZEN into XACML
      buildXACMLRequest(req.body),
      {
        auth: {
          username: URLS.axiomatics.username,
          password: PASSWORD,
        },
        headers: {
          'Content-Type': 'application/json',
        },
      }
    )
    // 2. Process the response - convert from a XACML/JSON response into an AuthZEN response
    .then(function (xr) {
      console.log(
        'Processing response from PDP and translating from XACML into AuthZEN'
      );
      res
        .status(200)
        .contentType('application/json')
        .send(translateXACMLResponse(xr.data));
    })
    .catch(function (error) {
      console.error('Error invoking the PDP or processing the response.');
      console.error(error);
      res
        .status(500)
        .send('Could not complete the request. Please check your logs.');
    });
}

async function evaluationsHandler(req, res) {
  await accessSecret();
  console.log('Entering AuthZEN XACML Proxy - MDP Request');
  // 1. Prepare request to XACML Authorization Service (PDP)
  axios
    .post(
      URLS.axiomatics.url,
      // 1.a Translate the incoming request from AuthZEN into XACML
      buildXACMLRequest(req.body, 'mdp_'),
      {
        auth: {
          username: URLS.axiomatics.username,
          password: PASSWORD,
        },
        headers: {
          'Content-Type': 'application/json',
        },
      }
    )
    // 2. Process the response - convert from a XACML/JSON response into an AuthZEN response
    .then(function (xr) {
      console.log(
        'Processing response from PDP and translating from XACML into AuthZEN'
      );
      res
        .status(200)
        .contentType('application/json')
        .send(translateXACMLResponse(xr.data));
    })
    .catch(function (error) {
      console.error('Error invoking the PDP or processing the response.');
      console.error(error);
      res
        .status(500)
        .send('Could not complete the request. Please check your logs.');
    });
}

app.post('/thales/access/v1/evaluation', async (req, res) => {
  callPDP(req, res, URLS.thales.url, '', '', true);
});

function callPDP(req, res, url, username, password, custom) {
  console.log('Entering AuthZEN XACML Proxy');
  // 1. Prepare request to XACML Authorization Service (PDP)
  const payload = custom
    ? buildVerboseXACMLRequest(req.body)
    : buildXACMLRequest(req.body);
  axios
    .post(
      url,
      // 1.a Translate the incoming request from AuthZEN into XACML
      payload,
      {
        auth: {
          username: username,
          password: password,
        },
        headers: {
          'Content-Type': 'application/json',
        },
      }
    )
    // 2. Process the response - convert from a XACML/JSON response into an AuthZEN response
    .then(function (xr) {
      console.log(
        'Processing response from PDP and translating from XACML into AuthZEN'
      );
      res
        .status(200)
        .contentType('application/json')
        .send(translateXACMLResponse(xr.data));
    })
    .catch(function (error) {
      console.error('Error invoking the PDP or processing the response.');
      console.error(error);
      res
        .status(500)
        .send('Could not complete the request. Please check your logs.');
    });
}

function translateSimplifiedConstraintsToSQL(
  caqResponse,
  targetTable,
  type = 'undefined'
) {
  const sqlTargetTable = caqToSqlMappings.tables[targetTable] || targetTable;
  console.debug('this is the response I have: ' + caqResponse);
  let modifiedCAQResponse = caqResponse
    .replaceAll('==', '=')
    .replaceAll('\n', ' ')
    .replaceAll('  ', ' ');
  const keys = Object.keys(caqToSqlMappings.fields);
  for (const key of keys) {
    modifiedCAQResponse = modifiedCAQResponse.replaceAll(
      key,
      caqToSqlMappings.fields[key]
    );
  }

  modifiedCAQResponse = modifiedCAQResponse
    .replace('Always evaluates to PERMIT', '1=1')
    .replace('Never evaluates to PERMIT', '1=0');

  const sqlStatement = `SELECT '${type}' as type, ${caqToSqlMappings.fields.default_id_column} FROM ${sqlTargetTable} WHERE ${modifiedCAQResponse}`;
  console.debug('SQL Statement: ' + sqlStatement);
  return sqlStatement;
}

async function searchHandler(req, res) {
  try {
    // await accessSecret();
    console.log('Entering AuthZEN XACML Proxy - Search API Request');
    const requestType = req.route.path.split('/').pop();
    // 1. Build the request to the CAQ
    const caqRequest = buildCAQRequest(req.body, requestType);
    // 2. Send request to CAQ
    console.debug('Post request to CAQ at ' + URLS.axiomatics.caq.url);
    axios
      .post(URLS.axiomatics.caq.url, caqRequest, {
        auth: {
          username: URLS.axiomatics.caq.username,
          password: CAQ_PASSWORD,
        },
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/plain',
        },
      })
      // 2. Process the response - convert from a XACML/JSON response into an AuthZEN response
      .then(async function (xr) {
        // Make this function async to await queryDB
        console.log(
          'Processing response from CAQ and translating from CAQ response into SQL statement'
        );
        // 3. Translate CAQ response into SQL SELECT statement
        let type = '';
        const authZENResponse = {results: []};
        if (requestType === 'action') {
          // Translate CAQ action response into AuthZEN response
          xr.data.split('\n').forEach((line) => {
            if (line.trim() !== '') {
              // Only process non-empty lines
              const actionName = line.trim().split('"')[1];
              if (actionName !== undefined) {
                authZENResponse.results.push({name: actionName});
              }
            }
          });
        } else {
          if (requestType === 'subject') {
            type = req.body.subject.type;
          } else if (requestType === 'resource') {
            type = req.body.resource.type;
          }
          const sqlStatement = translateSimplifiedConstraintsToSQL(
            xr.data,
            requestType,
            type
          );
          // 4. Send SQL SELECT statement to the database
          // 5. Translate the database response into AuthZEN response
          try {
            authZENResponse.results = await queryDB(sqlStatement); // Await the async queryDB
          } catch (error) {
            console.error('Error querying the database:', error.message);
            res
              .status(500)
              .contentType('text/plain')
              .send('Database query failed: ' + error.message);
            return; // Exit early if the query fails
          }
        }

        // 6. Send the AuthZEN response back to the client
        res.status(200).contentType('application/json').send(authZENResponse);
      })
      .catch(function (error) {
        console.error('Error invoking the CAQ or processing the response.');
        //console.error(error);
        res
          .status(500)
          .contentType('text/plain')
          .send('Cannot process request: ' + error);
      });
  } catch (error) {
    //console.error(error);
    res
      .status(500)
      .contentType('text/plain')
      .send('Cannot process request: ' + error);
  }
}

async function queryDB(sqlStatement) {
  console.log('Querying the database with SQL statement: ' + sqlStatement);
  return new Promise((resolve, reject) => {
    // Connect to the SQLite database
    const db = new sqlite3.Database(
      dbFilePath,
      sqlite3.OPEN_READONLY,
      (err) => {
        if (err) {
          console.error(
            'Error connecting to the SQLite database.',
            err.message
          );
          return reject(
            new Error('Error connecting to the database: ' + err.message)
          );
        }
        console.debug('Connected to the SQLite database.');
      }
    );

    db.all(sqlStatement, [], (err, rows) => {
      if (err) {
        console.error('Error running SQL query:', err.message);
        db.close((closeErr) => {
          if (closeErr) {
            console.error(
              'Error closing the database connection after query error:',
              closeErr.message
            );
          }
        });
        return reject(new Error('Error executing query: ' + err.message));
      }

      // Assuming the rows are in the format expected by AuthZEN directly
      // or that they will be transformed later if needed.
      // For now, returning the raw rows.
      console.debug(`Query returned ${rows.length} rows.`);

      db.close((closeErr) => {
        if (closeErr) {
          console.error(
            'Error closing the database connection:',
            closeErr.message
          );
          // Potentially reject here as well if a clean close is critical,
          // but the data (rows) has been retrieved.
        }
        console.log('Closed the database connection.');
      });
      resolve(rows);
    });
  });
}

function validate(searchRequest, type = 'subject') {
  // 1. Check the mandatory categories are present
  if (searchRequest.resource === undefined) return false;
  if (searchRequest.subject === undefined) return false;
  if (searchRequest.action === undefined && type !== 'action') return false;
  // 2. Check the mandatory attribute types are present
  if (searchRequest.resource.type === undefined) return false;
  if (searchRequest.subject.type === undefined) return false;
  // 3.1 Check that action name is present for subject and resource search
  if (
    (type === 'subject' || type === 'resource') &&
    searchRequest.action.name === undefined
  )
    return false;
  // 3.2 Check that action name is not present for action search
  if (type === 'action' && searchRequest.action !== undefined) return false;
  // 4.1 Check that resource ID is not present for resource search
  if (searchRequest.resource.id !== undefined && type === 'resource')
    return false;
  // 4.2 Chek that subject ID is not present for subject search
  if (searchRequest.subject.id !== undefined && type === 'subject')
    return false;
  return true;
}

function buildCAQRequest(authzenSearchRequest, type = 'subject') {
  console.log('Building CAQ request from AuthZEN request');
  const isValid = validate(authzenSearchRequest, type);
  console.debug('Is the AuthZEN search request valid?' + isValid);
  if (!isValid) throw new Error('Invalid AuthZEN Search Request');

  // Build the CAQ request from the AuthZEN request
  const caqRequest = {};
  caqRequest.pdpDecisionSet = ['PERMIT'];
  caqRequest.mockedAttributes = [];
  caqRequest.providedAttributes = [];
  if (type !== 'action') {
    const actionAttribute = {
      attribute: attributeMappings['action.name'], // Updated: Use mapping
      values: [authzenSearchRequest.action.name],
    };
    caqRequest.providedAttributes.push(actionAttribute);
  }
  const resourceType = {
    attribute: attributeMappings['resource.type'], // Updated: Use mapping
    values: [authzenSearchRequest.resource.type],
  };
  caqRequest.providedAttributes.push(resourceType);
  if (type !== 'resource') {
    // Only add resource ID if not searching for resources
    const resourceId = {
      attribute: attributeMappings['resource.id'], // Updated: Use mapping
      values: [authzenSearchRequest.resource.id],
    };
    caqRequest.providedAttributes.push(resourceId);
  }
  const subjectType = {
    attribute: attributeMappings['subject.type'], // Updated: Use mapping
    values: [authzenSearchRequest.subject.type],
  };
  caqRequest.providedAttributes.push(subjectType);
  if (type !== 'subject') {
    // Only add subject ID if not searching for subjects
    const subjectId = {
      attribute: attributeMappings['subject.id'], // Updated: Use mapping
      values: [authzenSearchRequest.subject.id],
    };
    caqRequest.providedAttributes.push(subjectId);
  }
  console.debug(
    'CAQ Request built from AuthZEN request: ' + JSON.stringify(caqRequest)
  );
  return caqRequest;
}

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`AuthZEN-to-XACML Proxy now running on port ${PORT}`);
});
