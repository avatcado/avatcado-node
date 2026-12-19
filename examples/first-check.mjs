import Avatcado from '@avatcado/node';

const apiKey = process.env.AVATCADO_TEST_KEY;
if (!apiKey?.startsWith('avat_test_')) {
  throw new Error('Set AVATCADO_TEST_KEY to a test key.');
}

const client = new Avatcado(apiKey);
const { data, error } = await client.vat.validate({ vatNumber: 'DE111111111' });
if (error) {
  console.error(error.code);
  process.exitCode = 1;
} else {
  console.log(data.data.valid ? 'Valid' : 'Not registered');
}
