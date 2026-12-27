export type WordStatus = 'mastered' | 'learning' | 'new'

export type SerializedFSRSCard = {
    due: string
    stability: number
    difficulty: number
    scheduled_days: number
    learning_steps: number
    reps: number
    lapses: number
    state: number
    last_review?: string
}

export type Word = {
    id: string
    term: string
    lemma?: string
    translation: string
    definition?: string
    sense?: string
    senseId?: string
    senseEvidence?: import('./types').SenseEvidence
    senseAliases?: string[]
    partOfSpeech: 'noun' | 'verb' | 'adjective' | 'adverb' | 'phrase' | 'proper noun' | 'unknown'
    example: string
    exampleTranslation?: string
    sourceSentence?: string
    sourceUrl?: string
    sourceTitle?: string
    language?: string
    targetLanguage?: string
    identityKey?: string
    status: WordStatus
    strength: number
    dueInDays: number
    lapses: number
    source: string
    tags: string[]
    fsrs?: SerializedFSRSCard
    createdAt?: number;
    updatedAt?: number;
    /** Absolute due timestamp in ms, denormalized for indexed due queries. */
    dueAtMs?: number;
    /** 1 when the word is due now, 0 otherwise. Computed from dueAtMs; may go stale. */
    dueFlag?: 0 | 1;
}

export const EMPTY_WORDS: Word[] = []

export { VOCAB_REVISION_KEY } from './revision'

export const demoWords: Word[] = [
    {
        id: 'w1',
        term: 'gezellig',
        translation: 'cosy, convivial',
        partOfSpeech: 'adjective',
        example: 'Het was een gezellige avond met vrienden.',
        status: 'mastered',
        strength: 94,
        dueInDays: 21,
        lapses: 0,
        source: 'NOS article',
        tags: ['culture']
    },
    {
        id: 'w2',
        term: 'afspraak',
        translation: 'appointment, agreement',
        partOfSpeech: 'noun',
        example: 'Ik heb morgen een afspraak bij de tandarts.',
        status: 'mastered',
        strength: 88,
        dueInDays: 12,
        lapses: 1,
        source: 'Manual',
        tags: ['daily life']
    },
    {
        id: 'w3',
        term: 'ondanks',
        translation: 'despite',
        partOfSpeech: 'adverb',
        example: 'Ondanks de regen gingen we wandelen.',
        status: 'learning',
        strength: 52,
        dueInDays: 0,
        lapses: 3,
        source: 'De Volkskrant',
        tags: ['connectors']
    },
    {
        id: 'w4',
        term: 'verwachten',
        translation: 'to expect',
        partOfSpeech: 'verb',
        example: 'We verwachten veel bezoekers dit weekend.',
        status: 'learning',
        strength: 61,
        dueInDays: 0,
        lapses: 2,
        source: 'NOS article',
        tags: ['work']
    },
    {
        id: 'w5',
        term: 'inmiddels',
        translation: 'meanwhile, by now',
        partOfSpeech: 'adverb',
        example: 'Inmiddels is het project bijna klaar.',
        status: 'learning',
        strength: 38,
        dueInDays: 0,
        lapses: 4,
        source: 'Podcast transcript',
        tags: ['connectors']
    },
    {
        id: 'w6',
        term: 'uitdaging',
        translation: 'challenge',
        partOfSpeech: 'noun',
        example: 'Deze baan is een echte uitdaging.',
        status: 'learning',
        strength: 70,
        dueInDays: 1,
        lapses: 1,
        source: 'LinkedIn post',
        tags: ['work']
    },
    {
        id: 'w7',
        term: 'zich voordoen',
        translation: 'to occur, to arise',
        partOfSpeech: 'phrase',
        example: 'Er deed zich een probleem voor.',
        status: 'new',
        strength: 12,
        dueInDays: 0,
        lapses: 0,
        source: 'De Volkskrant',
        tags: ['formal']
    },
    {
        id: 'w8',
        term: 'duurzaam',
        translation: 'sustainable',
        partOfSpeech: 'adjective',
        example: 'Het bedrijf investeert in duurzame energie.',
        status: 'mastered',
        strength: 91,
        dueInDays: 30,
        lapses: 0,
        source: 'NOS article',
        tags: ['environment']
    },
    {
        id: 'w9',
        term: 'beslissen',
        translation: 'to decide',
        partOfSpeech: 'verb',
        example: 'Wij moeten vandaag beslissen.',
        status: 'mastered',
        strength: 86,
        dueInDays: 9,
        lapses: 1,
        source: 'Manual',
        tags: ['work']
    },
    {
        id: 'w10',
        term: 'nauwelijks',
        translation: 'hardly, barely',
        partOfSpeech: 'adverb',
        example: 'Ik heb nauwelijks geslapen.',
        status: 'learning',
        strength: 44,
        dueInDays: 0,
        lapses: 3,
        source: 'Podcast transcript',
        tags: ['connectors']
    },
    {
        id: 'w11',
        term: 'aanpak',
        translation: 'approach',
        partOfSpeech: 'noun',
        example: 'We hebben een nieuwe aanpak nodig.',
        status: 'new',
        strength: 8,
        dueInDays: 0,
        lapses: 0,
        source: 'LinkedIn post',
        tags: ['work']
    },
    {
        id: 'w12',
        term: 'toenemen',
        translation: 'to increase',
        partOfSpeech: 'verb',
        example: 'Het aantal fietsers blijft toenemen.',
        status: 'new',
        strength: 15,
        dueInDays: 2,
        lapses: 0,
        source: 'NOS article',
        tags: ['environment']
    },
]

export type Article = {
    id: string
    title: string
    source: string
    minutes: number
    newWords: number
    body: string[]
}

export const articles: Article[] = [
    {
        id: 'a1',
        title: 'Steeds meer Nederlanders kiezen voor de fiets',
        source: 'NOS · sample article',
        minutes: 4,
        newWords: 6,
        body: [
            'Het aantal fietsers in Nederland blijft toenemen. Ondanks het wisselvallige weer pakken steeds meer mensen de fiets naar hun werk.',
            'Gemeenten verwachten dat deze trend doorzet. Inmiddels investeren veel steden in bredere fietspaden en duurzame oplossingen.',
            'Toch doet zich een nieuwe uitdaging voor: er is nauwelijks genoeg ruimte om alle fietsen te parkeren. Een nieuwe aanpak is nodig.',
        ],
    },
    {
        id: 'a2',
        title: 'Hoe je een gezellige werkplek creëert',
        source: 'De Volkskrant · sample article',
        minutes: 6,
        newWords: 4,
        body: [
            'Een gezellige werkplek begint met kleine dingen. Planten, goed licht en een vaste afspraak voor koffie maken veel verschil.',
            'Teams die samen beslissen over de inrichting zijn vaak tevredener. Dat blijkt uit nieuw onderzoek.',
        ],
    },
    {
        id: 'a3',
        title: 'Podcast: Leren onderhandelen (transcript)',
        source: 'PDF · sample article',
        minutes: 12,
        newWords: 11,
        body: [
            'Onderhandelen is een vaardigheid die je kunt leren. De juiste aanpak hangt af van wat je verwacht van het gesprek.',
        ],
    },
]
