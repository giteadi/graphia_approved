// API calls go through the local backend proxy (OpenAI) to avoid CORS issues
const API_BASE = "/api";

export interface SpellingError {
  written: string;
  intended: string;
  gradeLevel: string;
  occurrence: number;
  occurrenceCount?: number;
  variants?: string[];
}

export interface AnalysisResult {
  report: string;
  image?: string;
  images?: string[];
  summary: {
    alignment: string;
    lineQuality: string;
    lineFormation: string;
    mechanics: string;
    spellingErrors: SpellingError[];
    grammarMistakes?: Array<{ type: 'agreement' | 'verb_construction' | 'extra_verb' | 'apostrophe' | 'omission' | 'word_usage' | 'past_tense' | 'plural' | 'syntax' | 'other'; example: string; reason?: string; errorWord?: string }>;
    uncertainWords?: Array<{ word: string; confidence: number; possibleAlternatives: string[] }>;
    highlightMap?: {
      redWords: string[];
      redPhrases: string[];
      strikePhrases: string[];
    };
    dysgraphiaIndicators: string[];
    assessmentRecommendation: string;
    probabilityEstimate: string;
    spellingScore: string;
    academicDiscrepancy: string;
    spatialOrganisationAnalysis?: string;
    horizontalAnalysis: string;
    verticalAnalysis: string;
    wordCount: number;
    transcription: string;
    displayTranscription?: string;  // OCR-normalized version for display
    confirmedCancellations?: Array<{ text: string; confidence: number; occurrence?: number }>;
    uncertainCancellations?: Array<{ text: string; confidence: number; reason: string; occurrence?: number }>;
    observedLetterFormationLetters?: string[];
    fluencyAnalysis: string;
    wpm: number;
    basalLevel: string;
    ceilingLevel: string;
    languageSkills: {
      sentenceBoundaries: string;
      grammar: string;
      pastTenseUsage: string;
    };
    scores: {
      alignment: number;
      lineQuality: number;
      mechanics: number;
      spelling: number;
      horizontal: number;
      vertical: number;
      spatialOrganisation: number;
      writingSpeed: number;
      letterFormation: number;
      grammar: number;
      sentenceBoundaries: number;
      pastTenseUsage: number;
    };
    runOnSentences?: number;
    missingCapitals?: number;
    missingPunctuation?: number;
    actionableStrategies?: string[];
    transcriptionIncomplete?: boolean;
  };
}

export interface InterventionHistory {
  tried: boolean;
  improved: 'yes' | 'no' | 'partial';
  details: string;
}

export async function analyzeHandwriting(
  imageBase64: string | string[],
  grade: string,
  studentContext?: string,
  observations?: string[],
  dataSources?: string[],
  timeTaken?: number,
  age?: string,
  interventionHistory?: InterventionHistory,
  knownDiagnoses?: string[],
  writingPrompt?: string,
  paperType?: string,
  writingInstrument?: string,
  timeGiven?: number,
  observationalNotes?: string,
  studentName?: string,
  contactEmail?: string,
  contactPhone?: string
): Promise<AnalysisResult> {
  const model = "gpt-4o";
  const imageArray = (Array.isArray(imageBase64) ? imageBase64 : [imageBase64])
    .filter(Boolean)
    .slice(0, 4);
  
    const prompt = [
      'GraphiaCheck handwriting analysis request.',
      '- Grade: ' + grade,
      age ? '- Chronological Age: ' + age : '',
      timeGiven ? '- Time Given (Allotted Time): ' + timeGiven + ' minutes' : '',
      timeTaken ? '- Time Taken (Actual Time Spent): ' + timeTaken + ' minutes' : '',
      writingPrompt ? '- Writing Prompt/Task Given: ' + writingPrompt : '',
      paperType ? '- Paper Type: ' + paperType : '',
      writingInstrument ? '- Writing Instrument: ' + writingInstrument : '',
      knownDiagnoses && knownDiagnoses.length > 0 ? '- Known Diagnoses: ' + knownDiagnoses.join(', ') : '',
      studentContext ? 'Additional Student Context: ' + studentContext : '',
      observationalNotes ? "Assessor's Observational Notes: " + observationalNotes : '',
      observations && observations.length > 0 ? 'Checkbox Clinical Observations: ' + observations.join(', ') : '',
      dataSources && dataSources.length > 0 ? 'Available Data Sources: ' + dataSources.join(', ') : '',
      'Response to Intervention (RTI) History:',
      interventionHistory?.tried
        ? '- Interventions Tried: Yes\n- Improvement Observed: ' + interventionHistory.improved.toUpperCase() + '\n- Intervention Details: ' + interventionHistory.details
        : '- Interventions Tried: No / Not Reported',
    ].filter(Boolean).join('\n');

  try {
    const token = localStorage.getItem('token') || '';
    const userRaw = localStorage.getItem('user');
    const user = userRaw ? JSON.parse(userRaw) : null;

    // ── DEBUG LOGS ──────────────────────────────────────────
    console.log('[gemini.ts] analyzeHandwriting called');
    console.log('[gemini.ts] API_BASE:', API_BASE);
    console.log('[gemini.ts] token present:', !!token, '| length:', token.length);
    console.log('[gemini.ts] token preview:', token ? token.slice(0, 20) + '...' : 'EMPTY');
    console.log('[gemini.ts] grade:', grade, '| model:', model);
    console.log('[gemini.ts] total pages/images:', imageArray.length);
    console.log('[gemini.ts] sending POST to', `${API_BASE}/analyze`);
    // ────────────────────────────────────────────────────────

    const imageContentBlocks = imageArray.map(img => ({
      type: 'image_url',
      image_url: {
        url: img.startsWith('data:') ? img : `data:image/jpeg;base64,${img}`,
      },
    }));

    const response = await fetch(`${API_BASE}/analyze`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'x-user-id': user?.id ? String(user.id) : '',
        'x-user-email': user?.email || '',
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        grade: grade,
        studentName: studentName,
        age: age,
        contactEmail: contactEmail,
        contactPhone: contactPhone,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              ...imageContentBlocks,
            ],
          },
        ],
      }),
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      const errorMessage = (errData as any)?.error || `HTTP ${response.status}`;
      console.error('[gemini.ts] Response NOT OK:', response.status, response.statusText);
      console.error('[gemini.ts] Error body:', errData);
      if (response.status === 402 || (errData as any)?.code === 'PAYMENT_REQUIRED') {
        throw new Error(`PAYMENT_REQUIRED: ${(errData as any)?.error || 'Payment required to generate analysis report.'}`);
      }
      if (response.status === 429) {
        throw new Error("API_QUOTA_EXCEEDED: The AI service is currently busy or the rate limit has been reached. Please wait a minute and try again.");
      }
      throw new Error(errorMessage);
    }

    console.log('[gemini.ts] Response OK:', response.status);

    const data = await response.json() as {
      choices?: { message: { content: string } }[];
      summary?: any;
      output_text?: string;
    };

    const text =
      (data as any).output_text ||
      (data as any).choices?.[0]?.message?.content ||
      "";
    const backendSummary = data.summary;
    
    if (!text.trim()) {
      throw new Error("AI returned an empty response. This may be due to safety filters or image clarity issues.");
    }
    
    // Use backend-provided summary if available, otherwise fall back to parsing JSON from report
    let summary = backendSummary || {
      alignment: "Not analyzed",
      lineQuality: "Not analyzed",
      lineFormation: "Not analyzed",
      mechanics: "Not analyzed",
      spellingErrors: [],
      dysgraphiaIndicators: [],
      assessmentRecommendation: "Not analyzed",
      probabilityEstimate: "Not analyzed",
      spellingScore: "Not analyzed",
      academicDiscrepancy: "Not analyzed",
      horizontalAnalysis: "Not analyzed",
      verticalAnalysis: "Not analyzed",
      wordCount: 0,
      transcription: "Not available",
      fluencyAnalysis: "Not analyzed",
      wpm: 0,
      basalLevel: "Not analyzed",
      ceilingLevel: "Not analyzed",
      languageSkills: {
        sentenceBoundaries: "Not analyzed",
        grammar: "Not analyzed",
        pastTenseUsage: "Not analyzed",
      },
      scores: {
        alignment: 0,
        lineQuality: 0,
        mechanics: 0,
        spelling: 0,
        horizontal: 0,
        vertical: 0,
        spatialOrganisation: 0,
        writingSpeed: 0,
        letterFormation: 0,
        grammar: 0,
        sentenceBoundaries: 0,
        pastTenseUsage: 0,
      },
    };

    // Fallback: Extract JSON summary from report text if backend didn't provide it
    if (!backendSummary) {
      const jsonMatch = text.match(/```json\s*([\s\S]*?)\s*```/);
      if (jsonMatch) {
        try {
          summary = JSON.parse(jsonMatch[1]);
        } catch (e) {
          console.error("Failed to parse summary JSON", e);
        }
      }
    }

    // Remove the JSON block from the report text for cleaner display
    const report = text.replace(/```json\s*[\s\S]*?\s*```/, "").trim();

    return {
      report,
      summary,
    };
  } catch (error: any) {
    console.error("OpenAI Analysis Error:", error);
    
    // Check for rate limit / quota errors
    const errorMessage = error?.message || String(error);
    if (errorMessage.includes("429") || errorMessage.toLowerCase().includes("quota") || errorMessage.toLowerCase().includes("rate limit")) {
      throw new Error("API_QUOTA_EXCEEDED: The AI service is currently busy or the rate limit has been reached. Please wait a minute and try again.");
    }
    
    if (errorMessage.toLowerCase().includes("safety")) {
      throw new Error("SAFETY_FILTER: The analysis could not be completed because the content triggered a safety filter. Please ensure the image is clear and contains educational content.");
    }

    throw error;
  }
}
