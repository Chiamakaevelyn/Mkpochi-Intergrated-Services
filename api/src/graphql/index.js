import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@as-integrations/express5';
import { typeDefs } from './schema.js';
import resolvers from './resolvers.js';
import { requireAuth } from '../middleware/auth.js';

export async function setupGraphQL(app) {
  const server = new ApolloServer({
    typeDefs,
    resolvers,
  });

  await server.start();

  // GraphQL endpoint with auth
  app.use('/api/graphql', expressMiddleware(server, {
    context: async ({ req }) => {
      // Run auth middleware to attach req.user
      try {
        await requireAuth(req, {}, () => {});
        return { user: req.user };
      } catch {
        throw new Error('Authentication required');
      }
    },
  }));

  console.log('✅ GraphQL endpoint on /api/graphql');
}
