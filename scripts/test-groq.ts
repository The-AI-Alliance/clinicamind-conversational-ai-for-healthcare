import OpenAI from 'openai';

async function main() {
  const client = new OpenAI({
    apiKey: process.env.GROQ_API_KEY,
    baseURL: 'https://api.groq.com/openai/v1',
  });

  console.log('Testing Groq API...');
  console.log(`API Key: ${process.env.GROQ_API_KEY?.substring(0, 10)}...`);

  try {
    const completion = await client.chat.completions.create({
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: 'Say hello' }],
      max_tokens: 10,
    });

    console.log('\n✅ Groq API working!');
    console.log('Response:', completion.choices[0]?.message?.content);
  } catch (error: any) {
    console.error('\n❌ Groq API error:');
    console.error('Status:', error.status);
    console.error('Message:', error.message);
    console.error('Full error:', JSON.stringify(error, null, 2));
  }
}

main().catch(console.error);
