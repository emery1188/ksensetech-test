const BASE_URL = 'https://assessment.ksensetech.com/api';

const API_KEY = process.env.DEMOMED_API_KEY || 'YOUR_API_KEY_HERE';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, options = {}, maxRetries = 5, baseDelayMs = 60000) {
  let attempt = 0;

  while (true) {
    try {
      const res = await fetch(url, {
        ...options,
        headers: {
          'x-api-key': API_KEY,
          'Accept': 'application/json',
          ...(options.headers || {})
        }
      });

      // Retry on 429 / 500 / 503
      if ([429, 500, 503].includes(res.status) && attempt < maxRetries) {
        const delay = baseDelayMs * Math.pow(2, attempt); // exponential backoff
        console.warn(`⚠️ ${res.status} from ${url}. Retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})`);
        attempt++;
        await sleep(delay);
        continue;
      }

      return res;
    } catch (err) {
      if (attempt >= maxRetries) {
        console.error(`Request failed after ${maxRetries} attempts:`, err.message);
        throw err;
      }
      const delay = baseDelayMs * Math.pow(2, attempt);
      console.warn(`Network error calling ${url}. Retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})`);
      attempt++;
      await sleep(delay);
    }
  }
}

function getField(obj, candidates) {
  for (const key of candidates) {
    if (obj && obj[key] !== undefined && obj[key] !== null && obj[key] !== '') {
      return obj[key];
    }
  }
  return null;
}


function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isNaN(n) ? null : n;
}

function parseBloodPressure(bpString) {
    if (!bpString || typeof bpString !== "string") {
        return { valid: false, error: "Invalid or empty input" };
    }

    // Trim spaces
    const bp = bpString.trim();

    // Check basic pattern: something/something
    if (!/^\d+\/\d+$/.test(bp)) {
        return { valid: false, error: "Format must be systolic/diastolic" };
    }

    // Split into components
    const [systolicStr, diastolicStr] = bp.split("/");

    // Convert to numbers
    const systolic = Number(systolicStr);
    const diastolic = Number(diastolicStr);

    // Validate numbers
    if (isNaN(systolic) || isNaN(diastolic)) {
        return { valid: false, error: "Both values must be numeric" };
    }

    return {
        valid: true,
        systolic,
        diastolic
    };
}

function scoreBloodPressure(patient) {
  const bloodPressureObj = parseBloodPressure(patient.blood_pressure);

  const systolic = toNumber(bloodPressureObj.systolic);
  const diastolic = toNumber(bloodPressureObj.diastolic);

  if (systolic === null || diastolic === null) {
    return { score: 0, invalid: true };
  }

  let points = 0;

  const isStage2 = systolic >= 140 || diastolic >= 90;
  const isStage1 = (systolic >= 130 && systolic <= 139) || (diastolic >= 80 && diastolic <= 89);
  const isElevated = (systolic >= 120 && systolic <= 129) && diastolic < 80;

  if (isStage2) {
    points = 3;
  } else if (isStage1) {
    points = 2;
  } else if (isElevated) {
    points = 1;
  } else {
    points = 0;
  }

  return { score: points, invalid: false };
}

function scoreTemperature(patient) {
  const tempRaw = getField(patient, ['temperature', 'temp_f', 'tempF', 'temp']);
  const temp = toNumber(tempRaw);

  if (temp === null) {
    return { score: 0, invalid: true };
  }

  if (temp >= 101.0) {
    return { score: 2, invalid: false };
  } else if (temp >= 99.6) {
    return { score: 1, invalid: false };
  } else {
    return { score: 0, invalid: false };
  }
}

function scoreAge(patient) {
  const ageRaw = getField(patient, ['age', 'age_years', 'years']);
  const age = toNumber(ageRaw);

  if (age === null) {
    return { score: 0, invalid: true };
  }

  if (age > 65) {
    return { score: 2, invalid: false };
  } else if (age >= 40) {
    return { score: 1, invalid: false };
  } else {
    return { score: 0, invalid: false };
  }
}

function hasFever(patient) {
  const tempRaw = getField(patient, ['temperature', 'temp_f', 'tempF', 'temp']);
  const temp = toNumber(tempRaw);
  if (temp === null) return { fever: false, invalid: true };
  return { fever: temp >= 99.6, invalid: false };
}

async function fetchAllPatients() {
  const allPatients = [];
  let page = 1;
  let paginationInfo;;

  while (true) {
    const url = `${BASE_URL}/patients?page=${page}`;
    console.log(`Fetching page ${page}...`);

    const res = await fetchWithRetry(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch patients (status ${res.status})`);
    }

    let response;
    try {
      response = await res.json();
    } catch (err) {
      console.error('Failed to parse JSON for page', page, err.message);
      break;
    }

    let patients = response.data;
    paginationInfo = response.pagination;
    

    if (!patients || patients.length === 0) {
      break;
    }

    allPatients.push(...patients);

    if (patients.length < 5) {
      break;
    }

    page++;
  }

  console.log(`Retrieved ${allPatients.length} patients total.`);
  return allPatients;
}

function analyzePatients(patients) {
  const highRiskIds = [];
  const feverIds = [];
  const dataQualityIds = [];

  for (const p of patients) {
    const id = String(getField(p, ['id', 'patientId', 'patient_id'] ?? 'unknown'));

    const bp = scoreBloodPressure(p);
    const temp = scoreTemperature(p);
    const age = scoreAge(p);

    const totalRisk = bp.score + temp.score + age.score;

    if (totalRisk >= 4) {
      highRiskIds.push(id);
    }

    const feverInfo = hasFever(p);
    if (feverInfo.fever) {
      feverIds.push(id);
    }

    if (bp.invalid || temp.invalid || age.invalid || feverInfo.invalid) {
      dataQualityIds.push(id);
    }
  }

  return {
    highRiskPatientIds: [...new Set(highRiskIds)],
    feverPatientIds: [...new Set(feverIds)],
    dataQualityIssueIds: [...new Set(dataQualityIds)],
  };
}

async function submitAssessment(results) {
  const url = `${BASE_URL}/submit-assessment`;

  const payload = {
    high_risk_patients: results.highRiskPatientIds,
    fever_patients: results.feverPatientIds,
    data_quality_issues: results.dataQualityIssueIds,
  };

  console.log('Submitting assessment payload:');
  console.log(JSON.stringify(payload, null, 2));

  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const text = await res.text();
  console.log(`Submission response (status ${res.status}):`);
  console.log(text);
}

async function main() {
  const patients = await fetchAllPatients();
  const results = analyzePatients(patients);

  console.log('Summary:');
  console.log('High-risk patient IDs:', results.highRiskPatientIds);
  console.log('Fever patient IDs:', results.feverPatientIds);
  console.log('Data quality issue IDs:', results.dataQualityIssueIds);

  await submitAssessment(results);
}

main().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
